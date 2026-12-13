"""分类器推理运行时：加载登记的 ONNX 分类器，按元数据预处理，批量推理并给出 top1/top2/margin。

后端：onnxruntime 优先（单线程，不挤占截图/触控），导入失败时退回 ``cv2.dnn``。
预处理严格按登记元数据：缩放到 ``inputSize``（[宽, 高]）、通道顺序、0–1 缩放；
归一化已写进模型第一层，这里不做。会话按 (路径, 大小, mtime) 缓存（LRU ≤ 2），文件变了自动重载。
"""

from __future__ import annotations

import math
import re
import threading
from collections import OrderedDict
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import cv2
import numpy as np

MAX_BATCH = 256
CACHE_SIZE = 2
MAX_PAD = 0.3
NAME_PATTERN = re.compile(r"^[A-Za-z0-9._-]{1,128}$")
BACKENDS = ("auto", "onnxruntime", "cv2")


class ClassifierError(ValueError):
    """分类器缺失 / 元数据损坏 / 不能当分类器用：消息是给用户看的中文。"""


def valid_name(name: Any) -> bool:
    return isinstance(name, str) and bool(NAME_PATTERN.fullmatch(name)) and name.strip(".") != ""


def _number(value: Any) -> float | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        return None
    return float(value)


@dataclass(frozen=True)
class ClassifierSpec:
    """元数据里与推理有关的部分（已校验）。"""

    classes: tuple[str, ...]
    width: int
    height: int
    channels: int  # 3 = rgb，1 = gray
    pad: float
    channel_order: str  # "RGB" | "BGR"
    scale: float  # 1/255（range 0-1）或 1.0（range 0-255）
    crop_top: float | None  # 只取框上部这一比例（竖条牌只有顶部有点数）
    input_name: str
    output_name: str


def parse_spec(meta: Any) -> ClassifierSpec:
    if not isinstance(meta, dict):
        raise ClassifierError("分类器登记信息损坏")
    classes = meta.get("classes")
    if not isinstance(classes, list) or not classes or not all(isinstance(c, str) and c for c in classes):
        raise ClassifierError("分类器登记信息损坏：缺少类别列表")
    if len(set(classes)) != len(classes):
        raise ClassifierError("分类器登记信息损坏：类别重复")
    size = meta.get("inputSize")
    if (
        not isinstance(size, (list, tuple))
        or len(size) != 2
        or any(type(v) is not int or not 8 <= v <= 1024 for v in size)
    ):
        raise ClassifierError("分类器登记信息损坏：inputSize 应为 [宽, 高]")
    color = meta.get("color", "rgb")
    if color not in ("rgb", "gray"):
        raise ClassifierError("分类器登记信息损坏：color 只能是 rgb 或 gray")
    pad = _number(meta.get("pad", 0.0))
    if pad is None or not 0 <= pad <= MAX_PAD:
        raise ClassifierError("分类器登记信息损坏：pad 应在 0–0.3")
    crop_top = None
    if meta.get("cropTop") is not None:
        crop_top = _number(meta["cropTop"])
        if crop_top is None or not 0.1 <= crop_top <= 1:
            raise ClassifierError("分类器登记信息损坏：cropTop 应在 0.1–1")
    info = meta.get("input", {})
    out = meta.get("output", {})
    if not isinstance(info, dict) or not isinstance(out, dict):
        raise ClassifierError("分类器登记信息损坏：input/output 应为对象")
    if info.get("layout", "NCHW") != "NCHW":
        raise ClassifierError("分类器输入布局不受支持（只支持 NCHW）")
    order = info.get("channelOrder", "RGB")
    if order not in ("RGB", "BGR"):
        raise ClassifierError("分类器登记信息损坏：channelOrder 只能是 RGB 或 BGR")
    value_range = info.get("range", "0-1")
    if value_range not in ("0-1", "0-255"):
        raise ClassifierError("分类器登记信息损坏：range 只能是 0-1 或 0-255")
    names = (info.get("name", "input"), out.get("name", "logits"))
    if not all(isinstance(n, str) and n for n in names):
        raise ClassifierError("分类器登记信息损坏：输入/输出名无效")
    return ClassifierSpec(
        classes=tuple(classes),
        width=size[0],
        height=size[1],
        channels=1 if color == "gray" else 3,
        pad=pad,
        channel_order=order,
        scale=1.0 / 255.0 if value_range == "0-1" else 1.0,
        crop_top=crop_top,
        input_name=names[0],
        output_name=names[1],
    )


@dataclass(frozen=True)
class ClassResult:
    index: int
    label: str
    confidence: float  # top1 概率
    second_index: int | None
    second_label: str | None
    second_confidence: float
    margin: float  # top1 − top2 概率差；只有一个类别时等于 top1


# ---- 预处理 -----------------------------------------------------------------------------------


def to_tensor_row(crop: np.ndarray, spec: ClassifierSpec) -> np.ndarray:
    """一张 BGR uint8 裁片 → [C,H,W] float32（缩放、通道顺序、0–1）。"""
    if not isinstance(crop, np.ndarray) or crop.dtype != np.uint8 or crop.ndim != 3 or crop.shape[2] != 3:
        raise ValueError("裁片必须是 BGR uint8 图像")
    if crop.shape[0] < 1 or crop.shape[1] < 1:
        raise ValueError("裁片为空")
    small = cv2.resize(crop, (spec.width, spec.height), interpolation=cv2.INTER_AREA)
    if spec.channels == 1:
        planes = cv2.cvtColor(small, cv2.COLOR_BGR2GRAY)[None, :, :]
    else:
        planes = small.transpose(2, 0, 1)
        if spec.channel_order == "RGB":
            planes = planes[::-1]
    return planes.astype(np.float32) * np.float32(spec.scale)


def stack_crops(crops: list[np.ndarray], spec: ClassifierSpec) -> np.ndarray:
    if not isinstance(crops, (list, tuple)) or not 1 <= len(crops) <= MAX_BATCH:
        raise ValueError(f"一次最多分类 {MAX_BATCH} 个裁片")
    return np.ascontiguousarray(np.stack([to_tensor_row(c, spec) for c in crops]))


def crop_window(
    frame_shape: tuple[int, ...], box: tuple[float, float, float, float], pad: float, crop_top: float | None
) -> tuple[int, int, int, int]:
    """框（整帧像素 x,y,w,h）→ 外扩 pad 并夹到图内的整数窗口 (x1,y1,x2,y2)。

    ``crop_top`` 先把框收成上部那一段，再外扩（外扩按收后的高度算）。窗口为空（框完全在画面外）报错。
    """
    height, width = frame_shape[:2]
    x, y, w, h = box
    if crop_top is not None:
        h = h * crop_top
    px, py = w * pad, h * pad
    x1, y1 = max(0, math.floor(x - px)), max(0, math.floor(y - py))
    x2, y2 = min(width, math.ceil(x + w + px)), min(height, math.ceil(y + h + py))
    if x2 <= x1 or y2 <= y1:
        raise ValueError("框超出画面范围")
    return x1, y1, x2, y2


def crop_boxes(
    frame_bgr: np.ndarray,
    boxes_xywh: list[tuple[float, float, float, float]],
    pad: float,
    size: tuple[int, int],
    color: str = "rgb",
    *,
    crop_top: float | None = None,
    channel_order: str = "RGB",
    scale: float = 1.0 / 255.0,
) -> np.ndarray:
    """从**整帧**裁（不受区域边界限制）：外扩 pad、夹到图内、INTER_AREA 缩放、BGR→RGB、×scale、NCHW。"""
    spec = ClassifierSpec(
        classes=("_",),
        width=int(size[0]),
        height=int(size[1]),
        channels=1 if color == "gray" else 3,
        pad=pad,
        channel_order=channel_order,
        scale=scale,
        crop_top=crop_top,
        input_name="input",
        output_name="logits",
    )
    crops = []
    for box in boxes_xywh:
        x1, y1, x2, y2 = crop_window(frame_bgr.shape, tuple(float(v) for v in box), pad, crop_top)
        crops.append(frame_bgr[y1:y2, x1:x2])
    return stack_crops(crops, spec)


# ---- 后端 -------------------------------------------------------------------------------------


class _OrtBackend:
    name = "onnxruntime"

    def __init__(self, data: bytes, spec: ClassifierSpec):
        import onnxruntime as ort

        options = ort.SessionOptions()
        options.intra_op_num_threads = 1
        options.inter_op_num_threads = 1
        options.log_severity_level = 3
        self._session = ort.InferenceSession(data, sess_options=options, providers=["CPUExecutionProvider"])
        inputs = {i.name for i in self._session.get_inputs()}
        outputs = {o.name for o in self._session.get_outputs()}
        if spec.input_name not in inputs or spec.output_name not in outputs:
            raise ClassifierError(f"分类器模型输入/输出名与登记不一致（需要 {spec.input_name} / {spec.output_name}）")
        self._spec = spec
        self._lock = threading.Lock()

    def run(self, batch: np.ndarray) -> np.ndarray:
        with self._lock:
            return self._session.run([self._spec.output_name], {self._spec.input_name: batch})[0]


class _CvBackend:
    name = "cv2.dnn"

    def __init__(self, data: bytes, spec: ClassifierSpec):
        self._net = cv2.dnn.readNetFromONNX(np.frombuffer(data, dtype=np.uint8))
        self._lock = threading.Lock()

    def run(self, batch: np.ndarray) -> np.ndarray:
        # 实测 opencv 5.0 的 dnn 在批大小变化（如 1→3→13）时会让整个进程崩溃（0xC0000409），
        # 所以固定逐张（批 1）推理：形状始终不变，单张约 0.05 ms 量级，兜底路径可以接受。
        with self._lock:
            rows = []
            for row in batch:
                self._net.setInput(np.ascontiguousarray(row[None]))
                rows.append(np.asarray(self._net.forward()).reshape(1, -1))
            return np.concatenate(rows, axis=0)


def _make_backend(data: bytes, spec: ClassifierSpec, backend: str):
    if backend not in BACKENDS:
        raise ValueError("未知的分类器后端")
    if backend in ("auto", "onnxruntime"):
        try:
            import onnxruntime  # noqa: F401
        except ImportError:
            if backend == "onnxruntime":
                raise ClassifierError("没有安装 onnxruntime，无法使用该后端") from None
        else:
            try:
                return _OrtBackend(data, spec)
            except ClassifierError:
                raise
            except Exception as exc:
                if backend == "onnxruntime":
                    raise ClassifierError(f"分类器模型无法加载：{exc}") from exc
                # auto：onnxruntime 读不了就交给 cv2.dnn 再试一次。
    try:
        return _CvBackend(data, spec)
    except Exception as exc:
        raise ClassifierError(f"分类器模型无法加载（ONNX 文件损坏或不受支持）：{exc}") from exc


def softmax(logits: np.ndarray) -> np.ndarray:
    values = np.asarray(logits, dtype=np.float64)
    values = values - values.max(axis=1, keepdims=True)
    exp = np.exp(values)
    return exp / exp.sum(axis=1, keepdims=True)


class ClassifierModel:
    """一个已加载的分类器。线程安全（后端 run 自带锁）。"""

    def __init__(self, name: str, meta: dict, onnx_bytes: bytes, backend: str = "auto"):
        self.name = name
        self.meta = meta
        self.spec = parse_spec(meta)
        self._backend = _make_backend(onnx_bytes, self.spec, backend)
        try:
            probe = self._infer(np.zeros((1, self.spec.channels, self.spec.height, self.spec.width), np.float32))
        except RuntimeError as exc:
            raise ClassifierError(f"分类器模型与登记不一致（输入尺寸/通道不符）或无法运行：{exc}") from exc
        if probe.shape != (1, len(self.spec.classes)):
            raise ClassifierError(
                f"分类器模型与登记不一致：输出 {tuple(probe.shape)}，登记类别 {len(self.spec.classes)} 个、"
                f"输入 {self.spec.width}×{self.spec.height}"
            )

    @property
    def backend(self) -> str:
        return self._backend.name

    @property
    def classes(self) -> tuple[str, ...]:
        return self.spec.classes

    def _infer(self, batch: np.ndarray) -> np.ndarray:
        try:
            logits = np.asarray(self._backend.run(batch), dtype=np.float32)
        except ClassifierError:
            raise
        except Exception as exc:
            raise RuntimeError(f"分类器推理失败：{exc}") from exc
        if logits.ndim != 2 or logits.shape[0] != batch.shape[0] or not np.isfinite(logits).all():
            raise RuntimeError("分类器输出无效")
        return logits

    def classify(self, crops: list[np.ndarray]) -> list[ClassResult]:
        """BGR uint8 裁片（已裁好，不再外扩）→ 每张 top1/top2/margin；一次最多 256 张。"""
        batch = stack_crops(list(crops), self.spec)
        return self._results(self._infer(batch))

    def classify_boxes(
        self,
        frame_bgr: np.ndarray,
        boxes_xywh: list[tuple[float, float, float, float]],
        *,
        pad: float | None = None,
        crop_top: float | None = None,
    ) -> list[ClassResult]:
        """从整帧按框裁（外扩 pad，缺省用元数据的 pad / cropTop）后分类；一次最多 256 个框。"""
        use_pad = self.spec.pad if pad is None else pad
        use_top = self.spec.crop_top if crop_top is None else crop_top
        batch = crop_boxes(
            frame_bgr,
            boxes_xywh,
            use_pad,
            (self.spec.width, self.spec.height),
            "gray" if self.spec.channels == 1 else "rgb",
            crop_top=use_top,
            channel_order=self.spec.channel_order,
            scale=self.spec.scale,
        )
        return self._results(self._infer(batch))

    def _results(self, logits: np.ndarray) -> list[ClassResult]:
        probs = softmax(logits)
        order = np.argsort(-probs, axis=1, kind="stable")
        classes = self.spec.classes
        results = []
        for row, ranked in zip(probs, order, strict=True):
            first = int(ranked[0])
            second = int(ranked[1]) if len(ranked) > 1 else None
            p1 = float(row[first])
            p2 = float(row[second]) if second is not None else 0.0
            results.append(
                ClassResult(
                    index=first,
                    label=classes[first],
                    confidence=p1,
                    second_index=second,
                    second_label=classes[second] if second is not None else None,
                    second_confidence=p2,
                    margin=p1 - p2,
                )
            )
        return results


# ---- 登记表入口与缓存 --------------------------------------------------------------------------


def _registry():
    """分类器登记表（WP-A 的 ``classifier_registry``）；单测里 monkeypatch 这个函数换成假的。"""
    from . import classifier_registry

    return classifier_registry


def list_classifiers() -> list[dict]:
    """已登记的分类器摘要；登记表不可用或出错时返回空列表（不影响 ``vision.models`` 的其它字段）。"""
    try:
        items = _registry().list_models()
    except Exception:
        return []
    result = []
    for item in items or []:
        if not isinstance(item, dict):
            continue
        name, classes, size = item.get("name"), item.get("classes"), item.get("inputSize")
        if (
            not valid_name(name)
            or not isinstance(classes, list)
            or not classes
            or not isinstance(size, (list, tuple))
            or len(size) != 2
        ):
            continue
        result.append(
            {
                "id": name,
                "name": name,
                "classes": list(classes),
                "inputSize": list(size),
                "color": item.get("color", "rgb"),
            }
        )
    return result


_cache: OrderedDict[tuple, ClassifierModel] = OrderedDict()
_cache_lock = threading.Lock()


def clear_cache() -> None:
    with _cache_lock:
        _cache.clear()


def _stamp(path: Path) -> tuple[int, int] | None:
    try:
        info = path.stat()
    except OSError:
        return None
    return info.st_size, info.st_mtime_ns


def load(name: str, backend: str = "auto") -> ClassifierModel:
    """按登记名加载分类器（LRU ≤ 2；键含 onnx/元数据文件的大小与 mtime，文件变了自动重载）。"""
    if not valid_name(name):
        raise ClassifierError("分类器名称无效")
    registry = _registry()
    meta = registry.read_meta(name)
    if not isinstance(meta, dict):
        raise ClassifierError(f"分类器不存在或登记信息损坏：{name}。请先在模型训练里训练分类器")
    onnx = Path(registry.onnx_path(name))
    onnx_stamp = _stamp(onnx)
    if onnx_stamp is None or not onnx.is_file():
        raise ClassifierError(f"分类器模型文件缺失：{name}.onnx，请重新训练或删除该分类器")
    key = (str(onnx), onnx_stamp, _stamp(onnx.with_suffix(".json")), backend)
    with _cache_lock:
        model = _cache.pop(key, None)
        if model is None:
            for stale in [k for k in _cache if k[0] == key[0]]:
                del _cache[stale]
            try:
                data = onnx.read_bytes()
            except OSError as exc:
                raise ClassifierError(f"分类器模型文件无法读取：{name}.onnx（{exc}）") from exc
            model = ClassifierModel(name, meta, data, backend)
        _cache[key] = model
        while len(_cache) > CACHE_SIZE:
            _cache.popitem(last=False)
        return model
