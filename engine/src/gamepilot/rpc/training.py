"""训练域 RPC：`model.dataset.*`（体检/导出）+ `model.train.*`（工具内训练）。

- preview/start 带 annotationSnapshot 时只使用内存中的当前标注，不要求活动工作区/工作流；
  images 为 data URL 池，annotations 为 imageId/label/归一化 rect/width/height，来源固定「当前标注」。
  空或非法快照直接报错，绝不回退磁盘数据；不保存或修改用户工作流。
- 不带快照时保持当前工作区标注扫描路径（`core/training/training_dataset.py` 体检/导出）；
- 训练由 `core/training/training_jobs.py` 在后台子进程里跑（训练依赖在宿主 ultralytics venv /
  训练版组件里，不在引擎 venv），本模块只做「根解析 + 参数校验 + 事件广播」：
  - `model.train.start` 立即返回 `{jobId, name}`，进度走 `model.train.progress` 通知；
  - `model.train.status` 查运行态；`model.train.cancel` 取消（terminate→kill）。

根：`workspace.active_root()`；没选工作区时回退当前工作流目录的父目录
（工作区 = 工作流所在的那层文件夹，见 WORKSPACE-CONTRACT §1）。

对 `SessionManager` / `RpcServer` 只在 `TYPE_CHECKING` 下 import 注解，运行期靠
`register(server, manager)` 的闭包参数，避免 rpc 包内循环 import（与其它分域模块一致）。
"""

from __future__ import annotations

import logging
import math
import os
import time
from typing import TYPE_CHECKING, Any

from .. import workspace
from ..core.classifier import classifier_registry
from ..core.training import (
    training_dataset,
    training_jobs,
    training_methods,
    training_snapshot,
    training_snapshot_preview,
)
from ..core.training import training_datasets as core_datasets
from ..protocol import (
    METHOD_MODEL_DATASET_EXPORT,
    METHOD_MODEL_DATASET_PREVIEW,
    METHOD_MODEL_TRAIN_CANCEL,
    METHOD_MODEL_TRAIN_START,
    METHOD_MODEL_TRAIN_STATUS,
    NOTIFY_MODEL_TRAIN_PROGRESS,
)
from .params import optional_str

logger = logging.getLogger("gamepilot.rpc.training")

if TYPE_CHECKING:  # 避免循环导入
    from .session import SessionManager
    from .stdio import RpcServer

__all__ = ["JOBS", "ProgressThrottle", "register"]

#: 进程内单任务训练调度器（`model.train.start/status/cancel` 共用）
JOBS = training_jobs.TrainingJobs()

#: 数据集体检的真实进度通知（`requestId` 可选：旧调用不发）
DATASET_PREVIEW_PROGRESS_METHOD = "model.dataset.preview.progress"

#: `model.train.start` 允许的 imgsz
IMGSZ_CHOICES = (480, 640, 800, 960, 1280)
#: `model.train.start` 允许的 device
DEVICE_CHOICES = ("auto", "cpu", "cuda")
METHOD_CHOICES = ("yolo", "classifier")
SPLIT_CHOICES = ("frame", "group")
AUGMENT_CHOICES = ("standard", "light", "none")
COLOR_CHOICES = classifier_registry.COLORS
CLASSIFIER_KEYS = frozenset({"inputSize", "color", "pad", "augment", "seed"})


class ProgressThrottle:
    """`model.train.progress` 节流：状态变化立即发，同一状态下 ≤2 次/秒。"""

    MIN_INTERVAL = 0.5

    def __init__(self, notify: Any) -> None:
        self._notify = notify
        self._last_ts = 0.0
        self._last_state = ""

    def __call__(self, payload: dict[str, Any]) -> None:
        state = str(payload.get("state") or "")
        now = time.monotonic()
        # 带阶段文字（`message`）的通知不节流：它们稀疏（状态切换 / 训练进程的 log 行），丢了用户看不到
        if payload.get("message") or state != self._last_state or now - self._last_ts >= self.MIN_INTERVAL:
            self._last_state = state
            self._last_ts = now
            self._notify(payload)


def _dataset_root(manager: SessionManager) -> str:
    """训练数据扫描根：当前工作区；没选工作区时回退当前工作流目录的父目录。"""
    root = workspace.active_root()
    if root:
        return root
    project = manager._require_project()
    parent = os.path.dirname(os.path.abspath(project.root))
    if not parent:
        raise ValueError("没有可用的工作区：先选择一个工作区（或在当前工作流所在文件夹里选一个）")
    return parent


def _int_param(params: dict[str, Any], key: str, default: int, minimum: int, maximum: int) -> int:
    raw = params.get(key)
    if raw is None:
        return default
    if isinstance(raw, bool) or not isinstance(raw, int):
        raise ValueError(f"{key} 必须是整数")
    if not minimum <= raw <= maximum:
        raise ValueError(f"{key} 必须在 {minimum}..{maximum} 之间")
    return raw


def _val_ratio(params: dict[str, Any]) -> float:
    raw = params.get("valRatio", 0.2)
    if isinstance(raw, bool) or not isinstance(raw, (int, float)) or not 0 < raw < 1 or not math.isfinite(raw):
        raise ValueError("valRatio 必须是 (0, 1) 之间的有限数值（默认 0.2）")
    return float(raw)


def _str_list(params: dict[str, Any], key: str) -> list[str] | None:
    """可选字符串数组参数（去空/去重）；缺失返回 None，类型不对报中文错误。"""
    raw = params.get(key)
    if raw is None:
        return None
    if not isinstance(raw, list) or not all(isinstance(item, str) for item in raw):
        raise ValueError(f"{key} 必须是字符串数组")
    values = [item.strip() for item in raw if item.strip()]
    return list(dict.fromkeys(values))


def _method(params: dict[str, Any]) -> str:
    raw = params.get("method")
    if raw is None:
        return "yolo"
    if not isinstance(raw, str) or raw not in METHOD_CHOICES:
        raise ValueError(f"method 只能是 {' / '.join(METHOD_CHOICES)}")
    return raw


def _image_sources(
    params: dict[str, Any], snapshot: training_snapshot.AnnotationSnapshot | None
) -> tuple[dict[str, Any] | None, ...] | None:
    """`imageSources`：与 `annotationSnapshot.images` 等长；没有快照时不允许单独出现。"""
    raw = params.get("imageSources")
    if raw is None:
        return None
    if snapshot is None:
        raise ValueError("imageSources 必须与 annotationSnapshot 一起传")
    return tuple(core_datasets._parse_sources(raw, len(snapshot.images)))


def _classifier_options(raw: object) -> training_methods.ClassifierOptions:
    """`classifier` 对象校验（中文报错）。"""
    if raw is None:
        return training_methods.ClassifierOptions()
    if not isinstance(raw, dict):
        raise ValueError("classifier 必须是对象")
    unknown = sorted(set(raw) - CLASSIFIER_KEYS)
    if unknown:
        raise ValueError(f"classifier 不支持这些参数：{', '.join(unknown)}")
    size_raw = raw.get("inputSize", "auto")
    input_size: tuple[int, int] | None = None
    if size_raw != "auto":
        if (
            not isinstance(size_raw, list)
            or len(size_raw) != 2
            or not all(isinstance(item, int) and not isinstance(item, bool) for item in size_raw)
            or (size_raw[0], size_raw[1]) not in training_methods.INPUT_SIZES
        ):
            allowed = " ".join(f"[{w},{h}]" for w, h in training_methods.INPUT_SIZES)
            raise ValueError(f"classifier.inputSize 只能是 'auto' 或 {allowed}")
        input_size = (size_raw[0], size_raw[1])
    color = raw.get("color", "rgb")
    if color not in COLOR_CHOICES:
        raise ValueError(f"classifier.color 只能是 {' / '.join(COLOR_CHOICES)}")
    pad = raw.get("pad", 0.05)
    if isinstance(pad, bool) or not isinstance(pad, (int, float)) or not math.isfinite(pad) or not 0 <= pad <= 0.3:
        raise ValueError("classifier.pad 必须是 0..0.3 之间的数值")
    augment = raw.get("augment", "standard")
    if augment not in AUGMENT_CHOICES:
        raise ValueError(f"classifier.augment 只能是 {' / '.join(AUGMENT_CHOICES)}")
    seed = raw.get("seed", 1234)
    if isinstance(seed, bool) or not isinstance(seed, int) or not 0 <= seed <= 2**31 - 1:
        raise ValueError("classifier.seed 必须是 0..2147483647 之间的整数")
    return training_methods.ClassifierOptions(input_size, color, float(pad), augment, seed)


def _train_request(
    params: dict[str, Any],
    root: str,
    snapshot: training_snapshot.AnnotationSnapshot | None = None,
) -> training_jobs.TrainRequest:
    """校验 `model.train.start` 参数 → `TrainRequest`（v3.1：训练范围 + 增量 baseModel；+ method/定位器/分类器）。"""
    method = _method(params)
    classifier = method == "classifier"
    merge_raw = params.get("mergeClasses", False)
    if not isinstance(merge_raw, bool):
        raise ValueError("mergeClasses 必须是布尔值")
    if merge_raw and classifier:
        raise ValueError("mergeClasses 只用于 YOLO 定位器（method 为 yolo）")
    if params.get("classifier") is not None and not classifier:
        raise ValueError("classifier 参数只用于 method=classifier")
    split_raw = params.get("splitBy")
    if split_raw is not None and split_raw not in SPLIT_CHOICES:
        raise ValueError(f"splitBy 只能是 {' / '.join(SPLIT_CHOICES)}")
    split_by = split_raw or ("group" if classifier else "frame")
    classifier_options = _classifier_options(params.get("classifier")) if classifier else None
    image_sources = _image_sources(params, snapshot)

    val_ratio = _val_ratio(params)
    epochs = _int_param(params, "epochs", 30 if classifier else 100, 1, 200)
    imgsz = 640
    if not classifier:
        imgsz = _int_param(params, "imgsz", 640, 1, 1_000_000)
        if imgsz not in IMGSZ_CHOICES:
            raise ValueError(f"imgsz 只能是 {' / '.join(str(item) for item in IMGSZ_CHOICES)}")
    batch = _int_param(params, "batch", 64, 8, 256) if classifier else _int_param(params, "batch", 8, 1, 32)
    device = (optional_str(params, "device") or "auto").lower()
    if device not in DEVICE_CHOICES:
        raise ValueError(f"device 只能是 {' / '.join(DEVICE_CHOICES)}")
    name = (optional_str(params, "name") or "").strip()
    if name:
        name = classifier_registry.validate_name(name) if classifier else training_jobs.validate_model_name(name)

    # baseModel（v3.1）优先；原 base 参数保留兼容（等价 baseModel）。分类器不支持增量训练。
    base_name = optional_str(params, "baseModel") or optional_str(params, "base") or ""
    if classifier:
        if base_name.strip():
            raise ValueError("分类器暂不支持增量训练（不要传 baseModel）")
        base = training_jobs.DEFAULT_BASE
    else:
        base = training_jobs.resolve_base_model(base_name)

    classes = _str_list(params, "classes")
    if "classes" in params and classes is not None and not classes:
        raise ValueError("至少选择一个类别")
    if classifier and classes is not None and len(classes) < 2:
        raise ValueError("分类器至少需要 2 个类别")
    sources = _str_list(params, "sources")
    if snapshot is not None and sources is not None and sources != [training_snapshot.SOURCE_NAME]:
        raise ValueError("快照训练来源只能是「当前标注」")
    selected_classes: tuple[str, ...] = ()
    selected_sources: tuple[str, ...] = ()
    if classes is not None or sources:
        available = snapshot.options() if snapshot is not None else training_dataset.options(root)
        if classes is not None:
            available_classes = {str(item) for item in available.get("classes", [])}
            for label in classes:
                if label not in available_classes:
                    raise ValueError(f"类别「{label}」不在当前数据里")
            selected_classes = tuple(classes)
        if sources:
            available_sources = {
                str(item.get("workflow"))
                for item in available.get("sources", [])
                if isinstance(item, dict) and item.get("workflow")
            }
            kept = []
            for source in sources:
                if source in available_sources:
                    kept.append(source)
                else:
                    logger.warning("训练数据来源「%s」不存在，已忽略", source)
            selected_sources = tuple(kept)
    return training_jobs.TrainRequest(
        name=name,
        base=base,
        epochs=epochs,
        imgsz=imgsz,
        batch=batch,
        device=device,
        classes=selected_classes,
        sources=selected_sources,
        val_ratio=val_ratio,
        annotation_snapshot=snapshot,
        method=method,
        merge_classes=merge_raw,
        split_by=split_by,
        classifier=classifier_options,
        image_sources=image_sources,
    )

def register(server: RpcServer, manager: SessionManager) -> None:
    """注册训练数据 / 训练域 handler。"""

    @server.method(METHOD_MODEL_DATASET_PREVIEW)
    def _dataset_preview(params: dict[str, Any]) -> dict[str, Any]:
        sample_offset = params.get("sampleOffset", 0)
        if isinstance(sample_offset, bool) or not isinstance(sample_offset, int) or sample_offset < 0:
            raise ValueError("sampleOffset 必须是非负整数")
        if "annotationSnapshot" not in params:
            _image_sources(params, None)  # imageSources 不能单独出现
        sample_limit = params.get("sampleLimit", training_dataset.SAMPLE_LIMIT)
        if isinstance(sample_limit, bool) or not isinstance(sample_limit, int) or not 1 <= sample_limit <= 100:
            raise ValueError("sampleLimit 必须是 1..100 之间的整数")
        request_id = optional_str(params, "requestId")
        method = _method(params)

        def progress(phase: str, completed: int | None, total: int | None) -> None:
            # 只报真实进度；没有 requestId 的旧调用不发任何通知。
            if not request_id:
                return
            server.notify(
                DATASET_PREVIEW_PROGRESS_METHOD,
                {
                    "requestId": request_id,
                    "phase": phase,
                    "completed": completed,
                    "total": total,
                },
            )

        report = progress if request_id else None
        if "annotationSnapshot" in params:
            snapshot = training_snapshot.parse(params["annotationSnapshot"])
            image_sources = _image_sources(params, snapshot)
            if report is not None:
                # 内存快照没有磁盘文档/图片 hash 可读：真实计数就是 0/0。
                report("scan", 0, 0)
            result = training_snapshot_preview.preview(
                snapshot,
                classes=_str_list(params, "classes"),
                sources=_str_list(params, "sources"),
                sample_offset=sample_offset,
                sample_limit=sample_limit,
                image_sources=image_sources,
                method=method,
            )
            if report is not None:
                report("complete", 0, 0)
            return result
        return training_dataset.preview(
            _dataset_root(manager),
            classes=_str_list(params, "classes"),
            sources=_str_list(params, "sources"),
            sample_offset=sample_offset,
            sample_limit=sample_limit,
            progress=report,
            **({"method": method} if method != "yolo" else {}),
        )

    @server.method(METHOD_MODEL_DATASET_EXPORT)
    def _dataset_export(params: dict[str, Any]) -> dict[str, Any]:
        target = params.get("dir")
        if not isinstance(target, str) or not target.strip():
            raise ValueError("缺少参数 dir（导出目录）")
        return training_dataset.export(_dataset_root(manager), target.strip(), val_ratio=_val_ratio(params))

    @server.method(METHOD_MODEL_TRAIN_START)
    def _train_start(params: dict[str, Any]) -> dict[str, Any]:
        snapshot = training_snapshot.parse(params["annotationSnapshot"]) if "annotationSnapshot" in params else None
        root = "" if snapshot is not None else _dataset_root(manager)
        request = _train_request(params, root, snapshot)
        notify = ProgressThrottle(lambda payload: server.notify(NOTIFY_MODEL_TRAIN_PROGRESS, payload))
        return JOBS.start(root, request, notify)

    @server.method(METHOD_MODEL_TRAIN_STATUS)
    def _train_status(params: dict[str, Any]) -> dict[str, Any] | None:
        job_id = optional_str(params, "jobId")
        if job_id:
            return JOBS.status(job_id)
        # 不带 jobId = 问「当前/最近那个任务」：界面重开后靠它恢复进度（没任务返回 null）。
        return JOBS.current()

    @server.method(METHOD_MODEL_TRAIN_CANCEL)
    def _train_cancel(params: dict[str, Any]) -> dict[str, Any]:
        job_id = optional_str(params, "jobId")
        if not job_id:
            current = JOBS.current()
            if current is None:
                raise RuntimeError("没有训练任务可取消")
            job_id = str(current["jobId"])
        return JOBS.cancel(job_id)

    from . import training_datasets

    training_datasets.register(server, manager)
