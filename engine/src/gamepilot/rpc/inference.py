"""推理域 RPC：`ocr.*`（文字识别）与 `yolo.*`（AI 组件/模型管理）。

两者都无设备依赖（除了 `ocr.recognize` 取当前设备帧），共享「后台任务 + progress 通知」
的模式，因此放同一个模块（CONVENTIONS §11.3）。`yolo.install` 的安装线程与
`yolo.add_model` 的模型导入属于域逻辑，随本域一起从 `session.py` 搬出。

本模块对 `SessionManager` / `RpcServer` 只在 `TYPE_CHECKING` 下 import 注解，
运行期靠 `register(server, manager)` 的闭包参数，避免 rpc 包内循环 import。
"""

from __future__ import annotations

import contextlib
import logging
import threading
from pathlib import Path
from typing import TYPE_CHECKING, Any

from ..core.frame import Frame
from ..core.geometry import Rect
from ..core.ocr import OCR_MANAGER
from ..core.yolo import yolo_component
from ..core.yolo.yolo import YOLO_ASSIST_POOL, YOLO_MANAGER, inspect_model
from ..protocol import (
    METHOD_MODEL_REMOVE,
    METHOD_OCR_CANCEL,
    METHOD_OCR_LOAD,
    METHOD_OCR_RECOGNIZE,
    METHOD_OCR_STATUS,
    METHOD_YOLO_ADD_MODEL,
    METHOD_YOLO_ASSIST_WARMUP,
    METHOD_YOLO_INSPECT_MODEL,
    METHOD_YOLO_INSTALL,
    METHOD_YOLO_MODELS,
    METHOD_YOLO_REMOVE,
    METHOD_YOLO_SET_MODEL,
    METHOD_YOLO_STATUS,
    METHOD_YOLO_WARMUP,
    NOTIFY_OCR_PROGRESS,
    NOTIFY_OCR_RESULT,
    NOTIFY_YOLO_PROGRESS,
)
from ..sessions import assist_annotate
from .params import require_str

if TYPE_CHECKING:  # 避免循环导入
    from .session import SessionManager
    from .stdio import RpcServer

logger = logging.getLogger("gamepilot.rpc.inference")

__all__ = ["register"]


def register(server: RpcServer, manager: SessionManager) -> None:
    """注册推理域 handler（显式接收 manager，不做隐式全局）。"""

    @server.method(METHOD_OCR_STATUS)
    def _ocr_status(params: dict[str, Any]) -> dict[str, Any]:
        _ = params
        return OCR_MANAGER.status()

    @server.method(METHOD_OCR_LOAD)
    def _ocr_load(params: dict[str, Any]) -> dict[str, Any]:
        _ = params
        # 后台加载：立刻返回，避免 Rust 侧 RPC 超时（进度走 ocr.progress）
        return OCR_MANAGER.load(
            on_progress=lambda payload: server.notify(NOTIFY_OCR_PROGRESS, payload),
            wait=False,
        )

    @server.method(METHOD_OCR_RECOGNIZE)
    def _ocr_recognize(params: dict[str, Any]) -> dict[str, Any]:
        session = manager.get(require_str(params, "deviceId"))
        with session.lock:
            raw_frame = session.last_frame
        if raw_frame is None:
            raise RuntimeError("还没有可用画面，请先连接设备并等待首帧")
        rect = Rect.parse(params["rect"]) if params.get("rect") is not None else None
        h, w = raw_frame.shape[:2]
        # 复制帧：识别在后台线程跑，不能与会话截图循环共享同一块内存
        frame = Frame(image=raw_frame.copy(), size=(int(w), int(h)))
        device_id = require_str(params, "deviceId")

        def on_complete(result: dict[str, Any]) -> None:
            server.notify(
                NOTIFY_OCR_RESULT,
                {**result, "deviceId": device_id},
            )

        return OCR_MANAGER.begin_recognize(
            frame,
            rect,
            on_progress=lambda payload: server.notify(NOTIFY_OCR_PROGRESS, payload),
            on_complete=on_complete,
        )

    @server.method(METHOD_OCR_CANCEL)
    def _ocr_cancel(params: dict[str, Any]) -> dict[str, Any]:
        _ = params
        return OCR_MANAGER.cancel_recognize()

    # ---------------- YOLO 组件（可选下载） ----------------

    @server.method(METHOD_YOLO_STATUS)
    def _yolo_status(params: dict[str, Any]) -> dict[str, Any]:
        _ = params
        return {"component": yolo_component.status(), "runtime": YOLO_MANAGER.status()}

    @server.method(METHOD_YOLO_WARMUP)
    def _yolo_warmup(_params: dict[str, Any]) -> dict[str, Any]:
        return YOLO_MANAGER.warmup()

    @server.method(METHOD_YOLO_ASSIST_WARMUP)
    def _yolo_assist_warmup(params: dict[str, Any]) -> dict[str, Any]:
        model = require_str(params, "assistModel")
        raw = params.get("examples")
        if not isinstance(raw, list) or not raw:
            return YOLO_ASSIST_POOL.warmup(model)
        # 预热就把示例配置建好：首次检测不必再等 worker 重建视觉向量。
        prepared = assist_annotate.prepare(
            model,
            [dict(item) for item in raw if isinstance(item, dict)],
            params.get("textPrompts"),
        )
        if not prepared:
            return YOLO_ASSIST_POOL.warmup(model)
        return YOLO_ASSIST_POOL.warmup(model, prepared)

    @server.method(METHOD_YOLO_MODELS)
    def _yolo_models(params: dict[str, Any]) -> dict[str, Any]:
        _ = params
        return YOLO_MANAGER.models()

    @server.method(METHOD_YOLO_SET_MODEL)
    def _yolo_set_model(params: dict[str, Any]) -> dict[str, Any]:
        return YOLO_MANAGER.set_model(require_str(params, "model"))

    @server.method(METHOD_YOLO_ADD_MODEL)
    def _yolo_add_model(params: dict[str, Any]) -> dict[str, Any]:
        source = Path(require_str(params, "path"))
        if not source.is_file():
            raise RuntimeError(f"文件不存在: {source}")
        added = yolo_component.import_models(source)
        # 导入的权重必须真的能加载并登记：检查失败就撤销这次导入，不留未登记模型。
        try:
            for name in added:
                inspect_model(name)
        except Exception as exc:
            current = str(YOLO_MANAGER.models().get("model") or "")
            for name in added:
                if name == current:
                    continue  # 覆盖了当前模型：不删文件，避免把正在用的权重删掉
                with contextlib.suppress(Exception):
                    yolo_component.remove_model(name)
            raise RuntimeError(f"模型检查失败，已撤销导入：{exc}") from exc
        return {"added": added, "models": yolo_component.list_models()}

    @server.method(METHOD_YOLO_INSPECT_MODEL)
    def _yolo_inspect_model(params: dict[str, Any]) -> dict[str, Any]:
        name = require_str(params, "model")
        meta = inspect_model(name)
        return {
            "model": name,
            "modelType": meta["modelType"],
            "details": yolo_component.model_details(),
        }

    @server.method(METHOD_MODEL_REMOVE)
    def _model_remove(params: dict[str, Any]) -> dict[str, Any]:
        name = require_str(params, "name")
        current = str(YOLO_MANAGER.models().get("model") or "")
        if name == current:
            raise RuntimeError(f"「{name}」是当前使用的模型，先切换模型再删除")
        models = yolo_component.remove_model(name)
        return {"removed": True, "models": models}

    @server.method(METHOD_YOLO_INSTALL)
    def _yolo_install(params: dict[str, Any]) -> dict[str, Any]:
        source = str(params.get("source") or "").strip() or yolo_component.default_source()
        if not source:
            raise RuntimeError(
                "没有组件下载源：传入 source（http(s)/file:///本地 zip），或设置 GAMEPILOT_YOLO_COMPONENT_URL"
            )

        def run() -> None:
            try:
                result = yolo_component.install(
                    source,
                    on_progress=lambda payload: server.notify(NOTIFY_YOLO_PROGRESS, payload),
                )
                # 组件换了（版本/变体）→ 停掉旧 worker，下一次推理用新组件
                YOLO_MANAGER.shutdown()
                YOLO_ASSIST_POOL.shutdown()
                server.notify(
                    NOTIFY_YOLO_PROGRESS,
                    {"state": "done", "progress": 100.0, "stage": "AI 组件已就绪", "status": result},
                )
            except Exception as exc:  # 安装失败只通知，不影响引擎
                logger.warning("YOLO 组件安装失败: %s", exc)
                server.notify(NOTIFY_YOLO_PROGRESS, {"state": "error", "error": str(exc)})

        threading.Thread(target=run, name="yolo-install", daemon=True).start()
        return {"accepted": True}

    @server.method(METHOD_YOLO_REMOVE)
    def _yolo_remove(params: dict[str, Any]) -> dict[str, Any]:
        _ = params
        YOLO_MANAGER.shutdown()
        YOLO_ASSIST_POOL.shutdown()
        return yolo_component.remove()
