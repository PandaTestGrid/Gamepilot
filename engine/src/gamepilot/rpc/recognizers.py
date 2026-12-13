"""识别器域 RPC：`recognizer.enabled/threshold/search/detail/update/example/frames/frame_meta/frame_at/preview/live/probe/create`。

识别器是工作流里的识别配置（`graph.specs`），主要在会话里生效；这里做参数校验并把
改动落到「设备会话里的 live graph + 项目 graph.json」（`_set_recognizer_enabled`
要同时更新所有会话/runner 的 live graph、YOLO 的 `enabled_after_frame` 与投票态）。

`recognizer_edit_lock` 由本模块持有并被 `rpc/graph.py` 的 `recognizer.rename` 复用：
改名和改 spec 都会重写同一张图，拆分前就是同一把锁（行为不变）。

本模块对 `SessionManager` / `RpcServer` 只在 `TYPE_CHECKING` 下 import 注解，
运行期靠 `register(server, manager)` 的闭包参数，避免 rpc 包内循环 import。
"""

from __future__ import annotations

import os
import threading
from typing import TYPE_CHECKING, Any

from ..core.flow.flow_engine import FlowEngine
from ..core.graph import GRAPH_WRITE_LOCK, Graph
from ..core.recognizer import YoloRecognizer
from ..project import Project
from ..protocol import (
    METHOD_RECOGNIZER_CREATE,
    METHOD_RECOGNIZER_DETAIL,
    METHOD_RECOGNIZER_ENABLED,
    METHOD_RECOGNIZER_EXAMPLE,
    METHOD_RECOGNIZER_FRAME_AT,
    METHOD_RECOGNIZER_FRAME_META,
    METHOD_RECOGNIZER_FRAMES,
    METHOD_RECOGNIZER_LIVE,
    METHOD_RECOGNIZER_PREVIEW,
    METHOD_RECOGNIZER_PROBE,
    METHOD_RECOGNIZER_SEARCH,
    METHOD_RECOGNIZER_THRESHOLD,
    METHOD_RECOGNIZER_UPDATE,
)
from ..session import (
    _load_graph as load_session_graph,
)
from ..session import graph_recognizer_detail
from .params import optional_str, require_float, require_str

if TYPE_CHECKING:  # 避免循环导入
    from .session import SessionManager
    from .stdio import RpcServer

__all__ = ["recognizer_edit_lock", "register"]

#: 「改识别器配置」的串行锁（本模块的 update 与 `rpc/graph.py` 的 rename 共用）。
recognizer_edit_lock = threading.Lock()
#: 开关识别器的串行锁（enabled 要遍历所有会话的 live graph/engine）。
recognizer_enabled_lock = threading.Lock()


def register(server: RpcServer, manager: SessionManager) -> None:
    """注册识别器域 handler（显式接收 manager，不做隐式全局）。"""

    from .recognizer_annotations import register as register_annotations

    register_annotations(server, manager)

    @server.method(METHOD_RECOGNIZER_ENABLED)
    def _recognizer_enabled(params: dict[str, Any]) -> dict[str, Any]:
        with recognizer_enabled_lock:
            return _set_recognizer_enabled(params)

    def _set_recognizer_enabled(params: dict[str, Any]) -> dict[str, Any]:
        label = require_str(params, "label")
        enabled = params.get("enabled")
        if not isinstance(enabled, bool):
            raise ValueError("enabled 必须是布尔值")
        device_id = params.get("deviceId")
        selected = manager.get(device_id) if isinstance(device_id, str) and device_id else None
        workflow_root = optional_str(params, "workflowRoot")
        project = (
            Project(root=os.path.realpath(os.path.abspath(os.path.expanduser(workflow_root))))
            if workflow_root
            else selected.project
            if selected is not None
            else manager._require_project()
        )
        with GRAPH_WRITE_LOCK:
            graph = load_session_graph(project)
            result = graph.set_recognizer_enabled(label, enabled)
            graph.save()
        root = selected._root_key(project.root) if selected is not None else os.path.realpath(project.root)
        for session in list(manager.sessions.values()):
            with session.lock:
                targets = [session.graph] if session._same_root(session.project.root, root) else []
                targets.extend(
                    runner.graph for runner in session.runners.values() if session._same_root(runner.root, root)
                )
                seen: set[int] = set()
                for live_graph in targets:
                    if id(live_graph) in seen or label not in live_graph.specs:
                        continue
                    seen.add(id(live_graph))
                    live_graph.set_recognizer_enabled(label, enabled)
                    recognizer = live_graph.recognizers[label]
                    if isinstance(recognizer, YoloRecognizer):
                        recognizer.enabled_after_frame = session.index
                engines = [session.engine, *(runner.engine for runner in session.runners.values())]
                for engine in engines:
                    if id(engine.graph) not in seen:
                        continue
                    engine.detections.pop(label, None)
                    vote = engine._vote if isinstance(engine, FlowEngine) else engine.vote
                    vote.update(label, False)
                if id(session.engine.graph) in seen:
                    session._view_snapshot = None
        return result

    @server.method(METHOD_RECOGNIZER_THRESHOLD)
    def _threshold(params: dict[str, Any]) -> dict[str, Any]:
        label = require_str(params, "label")
        threshold = float(params.get("threshold", 0.82))
        device_id = params.get("deviceId")
        if isinstance(device_id, str) and device_id and device_id in manager.sessions:
            return manager.get(device_id).set_threshold(label, threshold)
        return manager.mutate_project_graph(
            lambda graph: (graph.set_threshold(label, threshold), {"label": label, "threshold": threshold})[1]
        )

    @server.method(METHOD_RECOGNIZER_SEARCH)
    def _recognizer_search(params: dict[str, Any]) -> dict[str, Any]:
        label = require_str(params, "label")
        search = str(params.get("search", "region"))
        device_id = params.get("deviceId")
        if isinstance(device_id, str) and device_id and device_id in manager.sessions:
            return manager.get(device_id).set_recognizer_search(label, search)
        return manager.mutate_project_graph(lambda graph: graph.set_recognizer_search(label, search))

    @server.method(METHOD_RECOGNIZER_DETAIL)
    def _recognizer_detail(params: dict[str, Any]) -> dict[str, Any]:
        label = require_str(params, "label")
        device_id = params.get("deviceId")
        if isinstance(device_id, str) and device_id and device_id in manager.sessions:
            return manager.get(device_id).recognizer_detail(label)
        # 示例是工作流的磁盘素材，与是否连接设备无关（与 graph.get / template.image 一致）。
        return graph_recognizer_detail(manager.project_graph(), label)

    @server.method(METHOD_RECOGNIZER_UPDATE)
    def _recognizer_update(params: dict[str, Any]) -> dict[str, Any]:
        with recognizer_edit_lock:
            return _update_recognizer(params)

    def _update_recognizer(params: dict[str, Any]) -> dict[str, Any]:
        session = manager.get(require_str(params, "deviceId"))
        label = require_str(params, "label")
        spec = params.get("spec")
        if not isinstance(spec, dict):
            raise RuntimeError("spec 必须是对象")
        new_label = params.get("newLabel")
        if new_label is not None and not isinstance(new_label, str):
            raise ValueError("newLabel 必须是字符串")
        result = session.recognizer_update(label, spec, new_label)
        updated = Graph.from_dict(result["graph"], session.project.root, path=session.project.graph_path)
        from ..sessions.yolo import sync_recognizer_update

        for other in list(manager.sessions.values()):
            if other is not session:
                sync_recognizer_update(other, updated, label, result["label"])
        return result

    @server.method(METHOD_RECOGNIZER_EXAMPLE)
    def _recognizer_example(params: dict[str, Any]) -> dict[str, Any]:
        session = manager.get(require_str(params, "deviceId"))
        label = require_str(params, "label")
        rect = params.get("rect")
        if not isinstance(rect, (list, tuple)) or len(rect) != 4:
            raise RuntimeError("rect 必须是 [x, y, w, h]")
        return session.add_example(
            label,
            [float(value) for value in rect],
            params.get("image"),
        )

    @server.method(METHOD_RECOGNIZER_FRAMES)
    def _recognizer_frames(params: dict[str, Any]) -> dict[str, Any]:
        session = manager.get(require_str(params, "deviceId"))
        return {"frames": session.frame_history(int(params.get("count", 20)))}

    @server.method(METHOD_RECOGNIZER_FRAME_META)
    def _recognizer_frame_meta(params: dict[str, Any]) -> dict[str, Any]:
        session = manager.get(require_str(params, "deviceId"))
        return session.frame_meta()

    @server.method(METHOD_RECOGNIZER_FRAME_AT)
    def _recognizer_frame_at(params: dict[str, Any]) -> dict[str, Any]:
        session = manager.get(require_str(params, "deviceId"))
        # nearest 默认 false（精确命中、滚出缓冲报错）；界面回放时可传 true 容错取最近帧
        return session.frame_at(
            int(require_float(params, "index")),
            nearest=bool(params.get("nearest", False)),
        )

    @server.method(METHOD_RECOGNIZER_PREVIEW)
    def _recognizer_preview(params: dict[str, Any]) -> dict[str, Any]:
        device_id = optional_str(params, "deviceId") or "offline"
        try:
            session = manager.get(device_id)
        except ValueError:
            # 模型标注（数据集里的已录帧）不需要设备会话：必须显式给 targetImage，
            # 实时预览（没给图）仍然要求设备在线，避免悄悄回退到空画面。
            if not params.get("targetImage"):
                raise ValueError(f"设备未连接: {device_id}") from None
            from ..sessions.yolo import OfflinePreviewSession, YoloService

            session = YoloService(OfflinePreviewSession(manager._require_project(), device_id))
        examples = params.get("examples")
        if not isinstance(examples, list):
            raise RuntimeError("examples 必须是数组")
        assist_model = params.get("assistModel")
        if "assistModel" in params and (not isinstance(assist_model, str) or not assist_model.strip()):
            raise ValueError("assistModel 必须是非空模型文件名")
        if "targetImage" in params and (not isinstance(params["targetImage"], str) or not params["targetImage"]):
            raise ValueError("targetImage 必须是有效图片 data URL")
        if "targetId" in params and not isinstance(params["targetId"], str):
            raise ValueError("targetId 必须是字符串")
        classes = params.get("classes", [])
        if not isinstance(classes, list) or any(not isinstance(item, str) or not item.strip() for item in classes):
            raise ValueError("classes 必须是非空类别名称组成的数组")
        return session.preview_yolo(
            str(params.get("previewId") or "default"),
            [dict(item) for item in examples if isinstance(item, dict)],
            conf=float(params.get("conf", 0.3)),
            iou=float(params.get("iou", 0.45)),
            imgsz=int(params.get("imgsz", 640)),
            tile=bool(params.get("tile", False)),
            tile_size=int(params.get("tileSize", 640)),
            tile_overlap=float(params.get("tileOverlap", 0.2)),
            freeze=bool(params.get("freeze", True)),
            assist_model=assist_model,
            target_image=params.get("targetImage"),
            target_id=params.get("targetId"),
            classes=classes,
            roi=params.get("roi"),
            text_prompts_input=params.get("textPrompts"),
        )

    @server.method(METHOD_RECOGNIZER_LIVE)
    def _recognizer_live(params: dict[str, Any]) -> dict[str, Any]:
        """运行时判定快照（为什么命中/未命中）；只读，不触发推理。"""
        session = manager.get(require_str(params, "deviceId"))
        return session.recognizer_live(require_str(params, "label"))

    @server.method(METHOD_RECOGNIZER_PROBE)
    def _recognizer_probe(params: dict[str, Any]) -> dict[str, Any]:
        """用已保存参数在当前帧同步试跑一次；会暂停运行时识别约 3 秒。"""
        session = manager.get(require_str(params, "deviceId"))
        return session.probe_recognizer(require_str(params, "label"))

    @server.method(METHOD_RECOGNIZER_CREATE)
    def _recognizer_create(params: dict[str, Any]) -> dict[str, Any]:
        session = manager.get(require_str(params, "deviceId"))
        label = require_str(params, "label")
        spec = params.get("spec")
        if not isinstance(spec, dict):
            raise RuntimeError("spec 必须是对象")
        return session.add_recognizer(label, spec)
