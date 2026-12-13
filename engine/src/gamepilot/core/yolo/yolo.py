"""YOLO 识别器的进程管理：一个常驻子进程 + 非阻塞的「最新一帧」推理。

为什么不直接在引擎进程里跑：
- `import torch + ultralytics` 约 2~5s、常驻 1~2GB；引擎进程还要管截图/触控，不能跟它绑死；
- 推理卡住/模型炸了，杀子进程即可恢复，不影响状态机。

为什么非阻塞（与 OCR 同一套思路）：
- 采集循环 8~28fps，GPU 推理 20~80ms；同步等会把采集拖慢。
- 提交后立刻返回**上一次**的结果，识别器按 `max_age_frames` 判断是否还新鲜。

线程/进程模型：
- 引擎侧只有一个 worker，所有 `yolo` 识别器共用：每次真正推理前把**最近活跃识别器**的
  词表/示例取并集再配置（`CONFIG_TTL_S` 内没再出现的淘汰）。不取并集的话两个识别器会
  每帧来回切配置，每个示例都要重跑一次视觉向量，CPU 版组件能慢到秒级；
- 同一时刻最多一个推理在飞，超出 `MIN_INTERVAL` 的请求直接复用缓存，天然限流；
- 预览弹窗活跃时（`PREVIEW_HOLD_S`）运行时识别暂停提交，避免抢 worker / 抢配置。
"""

from __future__ import annotations

import contextlib
import logging
import os
import subprocess
import sys
import threading
import time
from collections.abc import Iterator
from pathlib import Path
from typing import IO, Any

import numpy as np

from ..worker_ipc import read_message as _ipc_read
from ..worker_ipc import write_message as _ipc_write
from ..worker_process import spawn_worker, stop_worker
from . import yolo_component, yolo_models
from .yolo_prompts import TEXT_REFERENCE_PREFIX

logger = logging.getLogger("gamepilot.yolo")


def _read(stream: IO[bytes], timeout: float) -> Any:
    """读一条 IPC 消息。底层复用 OCR 的帧格式，但进程退出时要报 YOLO 的进程名。

    Windows 上子进程退出后，读它的 stdout 可能抛 `ValueError: read of closed file`
    而不是 EOFError；两种情况都按「子进程已关闭」处理，交给上层重启。
    """
    try:
        return _ipc_read(stream, timeout, label="YOLO")
    except (EOFError, ValueError, OSError) as exc:
        raise RuntimeError("YOLO 子进程已关闭") from exc


#: 冻结态（PyInstaller）启动 worker 的开关，由 `packaging/engine_sidecar_entry.py` 分派。
#: 与 OCR 同理：冻结态不能用 `sys.executable -m ...`，否则会再拉起一个完整引擎。
YOLO_WORKER_FLAG = "--yolo-worker"
#: 开发态覆盖：让 worker 用指定的 Python（装了 torch/ultralytics 的 venv）跑仓库里的
#: `gamepilot.core.yolo.yolo_worker`。用于组件还是旧版（不含标准 YOLO 分支）时验证切换：
#: `$env:GAMEPILOT_YOLO_WORKER_PYTHON="$env:APPDATA\gamepilot\trainer-venv\Scripts\python.exe"`
WORKER_PYTHON_ENV = "GAMEPILOT_YOLO_WORKER_PYTHON"
WORKER_READY_TIMEOUT_S = 180.0
INFER_TIMEOUT_S = 30.0
#: 推理节流：无论采集多快，最多每秒推 10 次
MIN_INTERVAL_S = 0.1
#: GPU 上识别可以跑到接近 30fps（CPU 上仍按 10fps 节流，避免饿死截图/触控）
GPU_MIN_INTERVAL_S = 0.033
#: 预览弹窗在跑时暂停运行时识别（秒）。预览和运行时识别共用一个 worker，词表/示例
#: 在两套配置之间来回切换会把时间全花在重建类向量上；线程抢 IO 锁还会把预览饿到
#: 十几秒（实测 CPU 组件 + 运行中识别出现过 10s+）。预览期间运行时直接复用缓存结果，
#: 弹窗关掉 3s 后自动恢复。
PREVIEW_HOLD_S = 3.0
#: 多个 yolo 识别器共用同一个 worker。每帧各提交各的示例会让配置来回切换
#: （每个示例都要重跑一次视觉向量，实测 14s 切了 8 次）——所以把最近活跃识别器的
#: 词表+示例取并集，只配置一次；超过 TTL 没再出现的识别器从并集里淘汰。
CONFIG_TTL_S = 120.0
#: 默认容忍的结果过期帧数（按采集帧序号计）
DEFAULT_MAX_AGE_FRAMES = 4
#: 引擎进程级的 CUDA 熔断：CUDA 报错后同一进程里的 CUDA 上下文已经不可靠，继续开
#: CUDA worker 只会每帧重启、每次重载模型（yolo-worker.log 里实测上百次）。
#: 记录第一次原因，之后所有 YoloManager（含辅助预览）都直接用 CPU。
_cuda_disabled_reason = ""
#: 出现这些关键字的推理错误视为 GPU 故障（其余错误如坏图、坏示例不熔断）
_GPU_FAILURE_MARKERS = ("cuda", "acceleratorerror", "out of memory", "cudnn")


def _is_gpu_failure(exc: BaseException) -> bool:
    text = str(exc).lower()
    return any(marker in text for marker in _GPU_FAILURE_MARKERS)


#: IPC / 子进程层的错误文本：说明 worker 进程本身有问题，而不是某个请求的参数错误
_WORKER_FAILURE_MARKERS = ("子进程", "worker", "管道", "消息过大", "返回异常")


def _is_worker_failure(exc: BaseException, manager: YoloManager | None) -> bool:
    """判断一次异常是否说明 worker 进程坏了（只有这种情况才值得丢弃已加载的模型）。"""
    if isinstance(exc, (EOFError, BrokenPipeError, OSError, TimeoutError)):
        return True
    if manager is not None:
        proc = manager._proc
        if proc is None or proc.poll() is not None:
            return True
    text = str(exc)
    return any(marker in text for marker in _WORKER_FAILURE_MARKERS)


class YoloManager:
    """管理子进程与最近一次检测结果（线程安全单例）。"""

    def __init__(self, *, model: str | None = None, force_cpu: bool = False) -> None:
        self._model_override = model
        self._lock = threading.RLock()
        self._io_lock = threading.Lock()
        self._proc: subprocess.Popen[bytes] | None = None
        #: worker 上报的推理设备（cuda/cpu）：GPU 上可以把识别节流放宽到 ~30fps
        self._device = ""
        self._stderr_file: IO[bytes] | None = None
        self._ready = threading.Event()
        self._error: str | None = None
        #: 串行化子进程启动：运行时识别和预览可能同时第一次用 worker，后到的等它起好，
        #: 不能直接抛"正在启动"（弹窗第一次预览就会失败）
        self._spawn_lock = threading.Lock()
        self._applied_key: tuple[Any, ...] | None = None
        #: CUDA 不可用时自动退回 CPU：驱动/显存问题会让 worker 每次推理都崩，
        #: 表现出来就是「每次检测都要等模型重新加载几十秒」。
        self._force_cpu = bool(force_cpu) or bool(_cuda_disabled_reason)
        #: 旧组件不上报模型类型时只提示一次（每帧重试会刷日志）
        self._report_warned = False
        self._model_selected: str | None = model if model is not None else yolo_component.selected_model()
        self._result: tuple[list[dict[str, Any]], int] | None = None
        self._inflight = False
        self._last_submit = 0.0
        #: 最近一次「带示例」预览调用的时刻：这类预览会改写 worker 配置，这段时间里
        #: 运行时识别让路（见 PREVIEW_HOLD_S）；固定类别模型的预览不碰配置，不设让路。
        self._preview_at = 0.0
        #: 最近活跃识别器的配置（词表+示例签名 → 最后出现时间）：worker 用它们的并集
        self._active_configs: dict[tuple[Any, ...], float] = {}
        #: 已经警告过的缺失示例（文件被删/改名）：只在第一次出现时提示，避免每帧刷日志
        self._missing_examples: set[str] = set()
        #: 并集为空的情况也只提示一次（避免每帧刷日志）
        self._empty_config_warned = False

    # ---------- 状态 ----------

    def available(self) -> bool:
        # 装了组件就用组件（引擎进程不需要 torch）；否则退回开发态的内置依赖
        if yolo_component.worker_exe() is not None:
            return True
        from . import yolo_infer

        return yolo_infer.available()

    def status(self) -> dict[str, Any]:
        from . import yolo_infer

        # 组件/模型查询会访问磁盘（首次统计组件目录可能耗时数秒）。这里只快照内存状态，
        # 绝不能让状态轮询占住 submit / 推理结果发布 / stop 共用的管理锁。
        with self._lock:
            proc = self._proc
            ready = self._ready.is_set()
            selected = self._model_selected
            runtime = {
                "device": self._device or "",
                "classes": list(self._applied_key[0]) if self._applied_key else [],
                "error": self._error,
            }
        model_name = selected or yolo_infer.default_model()
        # 类型只认登记（同名 json）；没有登记就是空——不按文件名/框架名猜。
        meta = yolo_models.read_meta(yolo_component.model_dir(), model_name)
        return {
            **yolo_infer.status(),
            "component": yolo_component.status(),
            "workerReady": proc is not None and proc.poll() is None and ready,
            **runtime,
            "model": model_name,
            "modelType": str(meta["modelType"]) if meta else "",
            "modelRegistered": meta is not None,
        }

    def warmup(self) -> dict[str, Any]:
        """后台预热：拉起 worker 并加载模型（不跑推理），界面打开弹窗时调用。

        失败不抛：把原因记进 error，状态接口照常返回，避免预热失败导致弹窗报错。
        """
        with self._lock:
            already = self._proc is not None and self._proc.poll() is None and self._ready.is_set()
        if already or not self.available():
            return self.status()
        try:
            self._ensure_worker()
        except Exception as exc:
            with self._lock:
                self._error = f"预热失败：{exc}"
        return self.status()

    def configure(self, examples: list[dict[str, Any]]) -> None:
        """预热用：拉起 worker 并把示例配置应用好（不推理）。

        worker 重建视觉向量是首次检测最贵的一步（几十个示例要几秒），
        放进预热里做，用户点「实时检测」时第一帧就不用等。
        """
        self._ensure_worker()
        self._ensure_config((), [dict(item) for item in examples])

    @property
    def device(self) -> str:
        """当前 worker 的推理设备（cuda/cpu；还没就绪时为空）。"""
        with self._lock:
            return self._device

    @property
    def preview_holding(self) -> bool:
        """预览/试跑让路期（PREVIEW_HOLD_S 内）：运行时识别这时的空结果不代表没命中。"""
        return time.monotonic() - self._preview_at < PREVIEW_HOLD_S

    # ---------- 配置并集 ----------

    @staticmethod
    def _config_key(classes: tuple[str, ...], examples: list[dict[str, Any]]) -> tuple[Any, ...]:
        """识别器配置的稳定签名（worker 只关心 path / rect / label）。"""
        return (
            tuple(classes),
            tuple(
                sorted(
                    (
                        str(item.get("path") or ""),
                        tuple(float(v) for v in (item.get("rect") or ())),
                        str(item.get("label") or ""),
                    )
                    for item in examples
                )
            ),
        )

    def _remember_config(self, classes: tuple[str, ...], examples: list[dict[str, Any]]) -> None:
        key = self._config_key(classes, examples)
        now = time.monotonic()
        # 同一张参考图换了框/标签（编辑示例、删掉中间一个示例后文件重排）：旧签名立刻作废，
        # 否则它会在 TTL 内继续参与并集，用旧框跑出一份错的类向量。
        reused = {
            str(item["path"]) for item in examples
            if item.get("path") and not str(item["path"]).startswith(TEXT_REFERENCE_PREFIX)
        }
        with self._lock:
            for stale_key in [
                item
                for item in self._active_configs
                if item != key and any(path in reused for path, _rect, _label in item[1])
            ]:
                del self._active_configs[stale_key]
            self._active_configs[key] = now
            cutoff = now - CONFIG_TTL_S
            for stale in [item for item, seen in self._active_configs.items() if seen < cutoff]:
                del self._active_configs[stale]

    def _union_config(self) -> tuple[tuple[str, ...], list[dict[str, Any]]]:
        """最近活跃识别器的词表+示例并集（顺序稳定，避免配置 key 抖动）。

        文件已经不存在的示例直接剔除：编辑识别器时示例会按序号重排文件名
        （删掉中间一个，后面的文件就会改名/消失），而这条旧配置还会在
        `CONFIG_TTL_S` 里继续参与并集。不剔除的话 worker 每次配置都会读到不存在
        的路径，一个坏示例就能让整台识别器推理失败。
        """
        with self._lock:
            keys = sorted(self._active_configs)
        classes = sorted({name for config_classes, _ in keys for name in config_classes})
        examples: dict[tuple[Any, ...], dict[str, Any]] = {}
        for _config_classes, config_examples in keys:
            for path, rect, label in config_examples:
                if not path or (not path.startswith(TEXT_REFERENCE_PREFIX) and not os.path.isfile(path)):
                    if path not in self._missing_examples:
                        self._missing_examples.add(path)
                        logger.warning("示例参考图已不存在，跳过（不影响其它示例）：%s", path)
                    continue
                self._missing_examples.discard(path)
                examples[(path, rect, label)] = {"path": path, "rect": list(rect), "label": label}
        return tuple(classes), [examples[key] for key in sorted(examples)]

    # ---------- 推理 ----------

    def preview(
        self,
        image: np.ndarray,
        examples: list[dict[str, Any]],
        *,
        conf: float,
        iou: float,
        imgsz: int,
        tile: bool,
        tile_size: int,
        tile_overlap: float,
    ) -> tuple[list[dict[str, Any]], float, float]:
        """弹窗「实时检测」预览：同步跑一次，不走节流/帧缓存。

        返回 (dets, 推理耗时ms)。耗时里包含等 worker 锁的时间（和运行时识别共用同一个
        worker），界面据此判断是"模型慢"还是"排队慢"。

        示例参考图由调用方先落盘（同一组路径），这样预览循环里只算一次视觉向量。
        """
        if not self.available():
            raise RuntimeError("AI 组件未安装：装好后再预览")
        # 只有预览会改写 worker 配置（带示例的 YOLOE 视觉提示）时才让运行时让路：
        # 两套示例配置来回重建会把时间全花在重建类向量上（实测十几秒）。
        # 固定类别模型的预览不碰配置（`_ensure_config` 空配置直接返回），运行时继续提交，
        # 否则投屏在一整段预览期间都会「未命中」，看起来就是忽有忽无地闪。
        self._preview_at = time.monotonic() if examples else 0.0
        self._ensure_worker()
        self._ensure_config((), [dict(item) for item in examples])
        started = time.perf_counter()
        try:
            infer_started, msg = self._preview_infer(
                image, conf=conf, iou=iou, imgsz=imgsz, tile=tile, tile_size=tile_size,
                tile_overlap=tile_overlap,
            )
        except Exception as exc:
            # GPU 出问题（CUDA unknown error/显存）时退回 CPU 重试一次：
            # 否则 worker 崩溃后每次预览都要重新加载模型，界面表现为几十秒一次。
            if self._device != "cuda" or self._force_cpu or not _is_gpu_failure(exc):
                raise
            self._trip_cuda(exc)
            self._stop_worker()
            self._ensure_worker()
            self._ensure_config((), [dict(item) for item in examples])
            started = time.perf_counter()
            infer_started, msg = self._preview_infer(
                image, conf=conf, iou=iou, imgsz=imgsz, tile=tile, tile_size=tile_size,
                tile_overlap=tile_overlap,
            )
        if not isinstance(msg, dict):
            raise RuntimeError("YOLO 子进程返回异常")
        if msg.get("type") == "error":
            raise RuntimeError(str(msg.get("error") or "YOLO 预览失败"))
        infer_ms = (time.perf_counter() - infer_started) * 1000
        queue_ms = (infer_started - started) * 1000
        raw = msg.get("dets")
        dets = [item for item in raw if isinstance(item, dict)] if isinstance(raw, list) else []
        return dets, queue_ms, infer_ms

    def _preview_infer(
        self,
        image: np.ndarray,
        *,
        conf: float,
        iou: float,
        imgsz: int,
        tile: bool,
        tile_size: int,
        tile_overlap: float,
    ) -> tuple[float, Any]:
        with self._io_lock:
            infer_started = time.perf_counter()
            proc = self._proc
            if proc is None or proc.stdin is None or proc.stdout is None:
                raise RuntimeError("YOLO 子进程不可用")
            _ipc_write(
                proc.stdin,
                {
                    "type": "infer",
                    "image": image,
                    "conf": conf,
                    "iou": iou,
                    "imgsz": imgsz,
                    "tile": tile,
                    "tile_size": tile_size,
                    "tile_overlap": tile_overlap,
                },
            )
            msg = _read(proc.stdout, INFER_TIMEOUT_S)
        if proc.poll() is not None:
            # worker 挂了：下次调用必须重新拉起，不能拿着死进程继续写。
            self._stop_worker()
        return infer_started, msg

    def submit(
        self,
        image: np.ndarray,
        classes: list[str],
        examples: list[dict[str, Any]],
        *,
        conf: float,
        iou: float,
        imgsz: int,
        tile: bool = False,
        tile_size: int = 640,
        tile_overlap: float = 0.2,
        frame_index: int,
    ) -> tuple[list[dict[str, Any]], int] | None:
        """提交一帧（非阻塞）。返回 `(dets, result_frame_index)`；不可用时返回 None。

        返回的可能是上一帧的结果；新鲜度由调用方用 `frame_index - result_frame_index` 判断。
        """
        with self._lock:
            if not self.available():
                return None
            # 记下这次请求（哪怕被节流/预览让路），并集里才有这台识别器的示例
            self._remember_config(tuple(classes), examples)
            now = time.monotonic()
            # 预览弹窗在跑：运行时识别先复用缓存结果（推理弹窗是当前焦点，别抢 worker）。
            # 预览关闭后不能把“冻结预览帧”的框带回游戏画面；否则刚保存 ROI 返回运行时
            # 时会先闪出一帧旧框，随后才换成真实游戏帧的结果。预览保持期结束时丢弃缓存，
            # 让运行时从当前游戏帧重新开始。
            if self.preview_holding:
                # 预览使用的是弹窗帧/ROI，不能把那份框直接投射到游戏画面；
                # 预览刚关闭的短暂让路期宁可空一帧，也不能显示错误位置并闪回。
                return ([], frame_index)
            if self._preview_at:
                self._preview_at = 0.0
                self._result = None
            interval = GPU_MIN_INTERVAL_S if self._device == "cuda" else MIN_INTERVAL_S
            if self._inflight or (now - self._last_submit) < interval:
                # 外部画面采集通常比 YOLO 推理快：复用短暂缓存，避免每个采集帧
                # 先清空再等待推理完成，表现为框疯狂闪烁。
                return self._result
            self._inflight = True
            self._last_submit = now
            cached = self._result
            union_classes, union_examples = self._union_config()
        threading.Thread(
            target=self._run,
            args=(
                image.copy(),
                union_classes,
                tuple(tuple(sorted(item.items())) for item in union_examples),
                conf,
                iou,
                imgsz,
                tile,
                tile_size,
                tile_overlap,
                frame_index,
            ),
            name="yolo-infer",
            daemon=True,
        ).start()
        return cached

    def _run(
        self,
        image: np.ndarray,
        classes: tuple[str, ...],
        examples: tuple[tuple[tuple[str, Any], ...], ...],
        conf: float,
        iou: float,
        imgsz: int,
        tile: bool,
        tile_size: int,
        tile_overlap: float,
        frame_index: int,
    ) -> None:
        example_maps = [dict(item) for item in examples]
        try:
            self._ensure_worker()
            self._ensure_config(classes, example_maps)
            with self._io_lock:
                proc = self._proc
                if proc is None or proc.stdin is None or proc.stdout is None:
                    raise RuntimeError("YOLO 子进程不可用")
                _ipc_write(
                    proc.stdin,
                    {
                        "type": "infer",
                        "image": image,
                        "conf": conf,
                        "iou": iou,
                        "imgsz": imgsz,
                        "tile": tile,
                        "tile_size": tile_size,
                        "tile_overlap": tile_overlap,
                    },
                )
                msg = _read(proc.stdout, INFER_TIMEOUT_S)
            if not isinstance(msg, dict):
                raise RuntimeError("YOLO 子进程返回异常")
            if msg.get("type") == "error":
                raise RuntimeError(str(msg.get("error") or "YOLO 推理失败"))
            raw = msg.get("dets")
            dets: list[dict[str, Any]] = (
                [item for item in raw if isinstance(item, dict)] if isinstance(raw, list) else []
            )
            with self._lock:
                self._result = (dets, frame_index)
                self._error = None
        except Exception as exc:  # 单次失败只记录，下一次请求会重启 worker
            logger.warning("YOLO 推理失败: %s", exc)
            with self._lock:
                self._error = str(exc)
            if self._device == "cuda" and not self._force_cpu and _is_gpu_failure(exc):
                self._trip_cuda(exc)
            self._stop_worker()
        finally:
            with self._lock:
                self._inflight = False

    # ---------- 子进程 ----------

    def _trip_cuda(self, exc: BaseException) -> None:
        """记录一次 CUDA 故障并熔断：本进程后续都走 CPU，不再反复拉起 CUDA worker。"""
        global _cuda_disabled_reason
        self._force_cpu = True
        if not _cuda_disabled_reason:
            _cuda_disabled_reason = str(exc) or exc.__class__.__name__
            logger.error(
                "YOLO 遇到 CUDA 故障，本进程之后改用 CPU（不再每帧重启 CUDA worker）：%s",
                _cuda_disabled_reason,
            )

    def _worker_env(self) -> dict[str, str]:
        env = os.environ.copy()
        if self._model_selected:
            env["GAMEPILOT_YOLO_MODEL"] = self._model_selected
        # 显式告诉 worker 模型目录：仓库 worker / 旧组件都可能不知道组件 models/ 在哪。
        env["GAMEPILOT_YOLO_MODEL_DIR"] = str(yolo_component.model_dir())
        if self._force_cpu:
            env["GAMEPILOT_YOLO_DEVICE"] = "cpu"
        return env

    # ---------- 模型 ----------

    def models(self) -> dict[str, Any]:
        from . import yolo_infer

        with self._lock:
            selected = self._model_selected
        return {
            "models": yolo_component.list_models(),
            # 前端据此区分「提示模型(prompt)」与「固定类别模型(fixed)」；
            # 没登记的模型显式 registered=False，前端不得再猜类型。
            "details": yolo_component.model_details(),
            "model": selected or yolo_infer.default_model(),
            "dir": str(yolo_component.model_dir()),
            "device": self._device or "",
        }

    def set_model(self, name: str) -> dict[str, Any]:
        if self._model_override is not None:
            raise RuntimeError("辅助预览模型不能修改全局模型")
        clean = str(name or "").strip()
        if not clean or os.path.basename(clean) != clean or "/" in clean or "\\" in clean:
            raise RuntimeError("模型名不合法")
        directory = yolo_component.model_dir()
        if not (directory / clean).is_file():
            raise RuntimeError(f"模型不存在: {clean}（先在上传/添加模型里导入）")
        meta = yolo_models.read_meta(directory, clean)
        if meta is None:
            # 未登记模型：先加载权重检查并登记（可能需要数秒），失败就不切换。
            meta = inspect_model(clean)
        yolo_component.save_selected_model(clean)
        with self._lock:
            self._model_selected = clean
        # 换模型要重启 worker（torch 权重在进程启动时加载）
        self._stop_worker()
        return {
            **self.models(),
            "reloading": True,
            "workerReady": False,
            "modelType": meta["modelType"],
            "modelRegistered": True,
        }

    def _worker_command(self) -> list[str]:
        # 开发态覆盖优先：用显式指定的 Python（装了 torch/ultralytics）跑仓库 worker，
        # 这样组件还是旧版时也能验证「标准检测模型」分支。
        python_override = os.environ.get(WORKER_PYTHON_ENV, "").strip()
        if python_override:
            return [python_override, "-m", "gamepilot.core.yolo.yolo_worker"]
        # 组件优先（用户数据目录里的独立 exe，自带 torch/模型）；开发态才回落到模块启动
        component = yolo_component.worker_exe()
        if component is not None:
            return [str(component), "--worker"]
        if getattr(sys, "frozen", False):
            return [sys.executable, YOLO_WORKER_FLAG]
        return [sys.executable, "-m", "gamepilot.core.yolo.yolo_worker"]

    def _ensure_worker(self) -> None:
        with self._lock:
            if self._proc is not None and self._proc.poll() is None and self._ready.is_set():
                return
        with self._spawn_lock:
            with self._lock:
                if self._proc is not None and self._proc.poll() is None and self._ready.is_set():
                    return
            try:
                self._spawn()
            except Exception as exc:
                if self._force_cpu:
                    raise
                # 显存/驱动问题会让 worker 起不来：退回 CPU 至少能跑，不比每次重载模型差。
                if not _is_gpu_failure(exc):
                    raise
                self._trip_cuda(exc)
                self._stop_worker()
                self._spawn()

    def _spawn(self) -> None:
        # worker 的 stderr 落文件：否则打包后它崩了完全没线索（只会表现为"每次检测都很慢"）
        stderr_target: IO[bytes] | int = subprocess.DEVNULL
        with contextlib.suppress(OSError):
            log_path = yolo_component.worker_log_path()
            log_path.parent.mkdir(parents=True, exist_ok=True)
            if log_path.is_file() and log_path.stat().st_size > 5 * 1024 * 1024:
                log_path.write_bytes(b"")
            handle = log_path.open("ab")
            self._stderr_file = handle
            stderr_target = handle
        proc = spawn_worker(self._worker_command(), env=self._worker_env(), stderr=stderr_target)
        with self._lock:
            self._proc = proc
            self._ready.clear()
            self._applied_key = None
        stdout: IO[bytes] | None = proc.stdout
        if stdout is None:
            self._stop_worker()
            raise RuntimeError("YOLO 子进程管道不可用")
        try:
            msg = _read(stdout, WORKER_READY_TIMEOUT_S)
        except Exception as exc:
            self._stop_worker()
            raise RuntimeError(f"YOLO 子进程启动失败: {exc}") from exc
        if not isinstance(msg, dict) or msg.get("type") != "ready":
            error = str(msg.get("error") if isinstance(msg, dict) else msg)
            self._stop_worker()
            raise RuntimeError(error or "YOLO 子进程启动失败")
        reported_type = str(msg.get("modelType") or "").strip().lower()
        if reported_type:
            raw_classes = msg.get("classes")
            self._register_model(
                reported_type,
                [str(item) for item in raw_classes] if isinstance(raw_classes, list) else [],
            )
        elif not self._report_warned:
            self._report_warned = True
            logger.warning(
                "AI 组件没有上报模型类型（组件版本过旧），无法校验/登记模型：%s；请更换 AI 组件",
                self._model_selected or "默认模型",
            )
        device = str(msg.get("device") or "").strip().lower()
        with self._lock:
            self._device = device
            self._ready.set()
        logger.info("YOLO 子进程就绪: device=%s", device or "unknown")
        if device != "cuda":
            # 装了 CPU 版组件时这里会一直是 cpu：界面/日志必须让人一眼看出为什么慢
            variant = yolo_component.worker_variant() or "unknown"
            logger.warning(
                "AI worker 在 CPU 上推理（variant=%s）：检测明显比 CUDA 慢，装 CUDA 版组件可快数倍",
                variant,
            )

    def _ensure_config(self, classes: tuple[str, ...], examples: list[dict[str, Any]]) -> None:
        if not classes and not examples:
            # 并集里的示例文件全没了（识别器被删/工作流被换）：别把空配置发给 worker。
            # 老组件会因此抛错并退出，导致每帧重启一次模型（几秒的加载）。
            if not self._empty_config_warned:
                self._empty_config_warned = True
                logger.warning("没有可用的示例参考图，跳过本次 YOLO 配置")
            return
        self._empty_config_warned = False
        key = (
            tuple(classes),
            tuple(
                (str(item.get("path")), tuple(item.get("rect") or ()), str(item.get("label") or ""))
                for item in examples
            ),
        )
        with self._lock:
            if self._applied_key == key:
                return
        with self._io_lock:
            with self._lock:
                if self._applied_key == key:
                    return
                proc = self._proc
            if proc is None or proc.stdin is None or proc.stdout is None:
                raise RuntimeError("YOLO 子进程不可用")
            _ipc_write(proc.stdin, {"type": "config", "classes": list(classes), "examples": examples})
            # worker 要为每个示例框重建一次视觉向量（内部 deepcopy 模型），示例多时
            # 这一段能到几十秒；留一条日志，避免和「推理慢」混在一起查。
            config_started = time.perf_counter()
            msg = _read(proc.stdout, INFER_TIMEOUT_S)
            config_ms = (time.perf_counter() - config_started) * 1000
            if config_ms >= 500:
                logger.warning(
                    "YOLO 配置重建慢: %.0fms（%d 个示例 / %d 个类别）",
                    config_ms,
                    len(examples),
                    len(classes),
                )
            if not isinstance(msg, dict) or msg.get("type") != "config_ok":
                error = str(msg.get("error") if isinstance(msg, dict) else msg)
                raise RuntimeError(error or "YOLO 配置失败")
            with self._lock:
                self._applied_key = key

    def _register_model(self, model_type: str, classes: list[str]) -> None:
        """worker 加载权重后上报的类型/类别 → 写回模型登记（登记是检查结果的缓存）。"""
        from . import yolo_infer

        name = self._model_selected or yolo_infer.default_model()
        if not yolo_infer.model_file(name).is_file():
            return
        try:
            yolo_models.record_inspection(yolo_component.model_dir(), name, model_type, classes)
        except (OSError, ValueError) as exc:
            self._stop_worker()
            raise RuntimeError(f"模型登记失败（{name}）：{exc}") from exc

    def _stop_worker(self) -> None:
        stderr_file = self._stderr_file
        self._stderr_file = None
        if stderr_file is not None:
            with contextlib.suppress(OSError):
                stderr_file.close()
        with self._lock:
            proc = self._proc
            self._proc = None
            self._ready.clear()
            self._applied_key = None
            self._device = ""
        stop_worker(proc)

    def shutdown(self) -> None:
        self._stop_worker()


YOLO_MANAGER = YoloManager()


def inspect_model(name: str) -> dict[str, Any]:
    """加载一次权重来检查类型/类别并写回登记（未登记模型在导入/切换时调用）。

    用独立 worker 而不是切换全局模型：检查失败不改变当前选择，也不影响正在跑的识别。
    检查固定用 CPU 启动，避免检查顺带触发 CUDA 熔断或抢占显存。
    """
    clean = str(name or "").strip()
    if not clean or os.path.basename(clean) != clean or "/" in clean or "\\" in clean:
        raise ValueError("模型名不合法")
    directory = yolo_component.model_dir()
    if not (directory / clean).is_file():
        raise RuntimeError(f"模型不存在: {clean}")
    manager = YoloManager(model=clean, force_cpu=True)
    try:
        manager._ensure_worker()
    finally:
        manager.shutdown()
    meta = yolo_models.read_meta(directory, clean)
    if meta is None:
        raise RuntimeError(f"AI 组件没有上报模型类型，无法登记模型 {clean}：请更换 AI 组件")
    return meta


class YoloAssistPool:
    """One isolated preview worker; never changes or pauses the runtime manager.

    The lease serializes auxiliary previews and model replacement, keeping memory bounded
    and preventing a model change/shutdown from killing another preview's worker.
    """

    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._manager: YoloManager | None = None
        self._signature: tuple[Any, ...] | None = None

    @staticmethod
    def validate_model(name: str) -> tuple[str, tuple[Any, ...]]:
        if not isinstance(name, str) or not name.strip():
            raise ValueError("assistModel 必须是非空模型文件名")
        clean = name.strip()
        if any(ch in clean for ch in "/\\:") or clean in (".", "..") or Path(clean).suffix.lower() != ".pt":
            raise ValueError("assistModel 只能使用已安装的 .pt 模型文件名，不能传路径")
        directory = yolo_component.model_dir().resolve()
        path = (directory / clean).resolve()
        if path.parent != directory or not path.is_file() or clean not in yolo_component.list_models():
            raise ValueError(f"辅助模型未安装: {clean}")
        meta = yolo_models.read_meta(directory, clean)
        if meta is None:
            # 首次使用的未登记模型：加载检查一次并登记，之后直接读登记。
            meta = inspect_model(clean)
        if str(meta.get("modelType")) != yolo_models.MODEL_TYPE_PROMPT:
            raise ValueError("辅助标注只支持提示模型（类别由示例/文字定义）")
        stat = path.stat()
        return clean, (str(path), stat.st_mtime_ns, stat.st_size)

    @contextlib.contextmanager
    def lease(self, name: str) -> Iterator[YoloManager]:
        with self._lock:
            clean, signature = self.validate_model(name)
            if self._signature != signature or self._manager is None:
                if self._manager is not None:
                    self._manager.shutdown()
                self._manager = YoloManager(model=clean)
                self._signature = signature
            try:
                yield self._manager
            except Exception as exc:
                # 只有 worker 进程本身坏了才丢弃（下次要冷启动几秒）；
                # 参数/示例等业务错误不能让已加载的模型白白重建。
                if not _is_worker_failure(exc, self._manager):
                    raise
                self._manager.shutdown()
                self._manager = None
                self._signature = None
                raise

    def warmup(self, name: str, examples: list[dict[str, Any]] | None = None) -> dict[str, Any]:
        """后台加载辅助模型（不推理）：切到本地 YOLOE 时先预热，首次标注不用等模型加载。

        `examples` 给了就顺带把示例配置也应用好，把「重建视觉向量」的几秒从
        首次检测挪到预热阶段（此时界面本来就有预热状态）。
        """
        with self._lock:
            clean, signature = self.validate_model(name)
            manager = self._manager
            if self._signature != signature or manager is None:
                if manager is not None:
                    manager.shutdown()
                manager = YoloManager(model=clean)
                self._manager = manager
                self._signature = signature
        manager.warmup()
        if examples:
            manager.configure(examples)
        return {"model": clean, "device": manager.device}

    def shutdown(self) -> None:
        with self._lock:
            if self._manager is not None:
                self._manager.shutdown()
            self._manager = None
            self._signature = None


YOLO_ASSIST_POOL = YoloAssistPool()
