"""扩展「定位 + 分类器」识别：参数校验、框去重、批量分类与阈值过滤（纯函数，设备/锁/取帧由 VisionService 负责）。

契约见 docs/classifier-training-design.md §2.7 与 docs/tool-extensions.md：
``confidence`` 是分类器 top1 概率；``ambiguous`` = 被 minMargin 丢弃的框数；``rejected`` = 被 minConfidence
丢弃的框数（先判置信度，再判 margin，一个框只计一次）；框坐标一律是整帧像素。
"""

from __future__ import annotations

import math
import time
from dataclasses import dataclass, field
from typing import Any

from ..classifier.classifier_runtime import MAX_BATCH, ClassifierModel
from .newvision import MAX_DETECTIONS, REGION_IDS, check_cancel, regions

IMGSZ_CHOICES = (480, 640, 800, 960, 1280)
MAX_CLASSIFY_BOXES = MAX_BATCH
MAX_COORDINATE = 1_000_000.0
#: 跨区域去重：交集占较小框的比例达到它也算同一个目标（手牌区与出牌区的相邻边缘）。
CONTAINED_RATIO = 0.8

DETECT_CLASSIFY_KEYS = {
    "deviceId",
    "locatorModel",
    "classifierModel",
    "regions",
    "locatorConfidence",
    "iou",
    "imgsz",
    "minConfidence",
    "minMargin",
    "pad",
    "cropTop",
    "frameId",
    "clockRegions",
}
CLASSIFY_KEYS = {"deviceId", "classifierModel", "boxes", "minConfidence", "minMargin", "pad", "cropTop", "frameId"}
BOX_KEYS = {"regionId", "x", "y", "width", "height"}


@dataclass(frozen=True)
class Thresholds:
    min_confidence: float
    min_margin: float
    pad: float | None  # None = 用分类器元数据里的 pad
    crop_top: float | None  # None = 用分类器元数据里的 cropTop（没有就不裁）


@dataclass(frozen=True)
class DetectClassifyRequest:
    device_id: str
    locator_model: str
    classifier_model: str
    rois: list[tuple[str, float, float, float, float]]
    locator_confidence: float
    iou: float
    imgsz: int
    thresholds: Thresholds
    frame_id: str | None
    # 用户标的闹钟区域 {self|up|down: (x, y, 宽, 高)}（归一化）；空 = 用内置窗口
    clock_regions: dict[str, tuple[float, float, float, float]] = field(default_factory=dict)


@dataclass(frozen=True)
class ClassifyRequest:
    device_id: str
    classifier_model: str
    boxes: list[tuple[str, float, float, float, float]]  # (regionId, x, y, w, h)，整帧像素，保持请求顺序
    thresholds: Thresholds
    frame_id: str | None


@dataclass(frozen=True)
class Outcome:
    detections: list[dict[str, Any]]
    ambiguous: int
    rejected: int
    classify_ms: float


# ---- 参数校验（中文报错）------------------------------------------------------------------------


def _check_keys(payload: dict, allowed: set[str], required: set[str]) -> None:
    extra = sorted(set(payload) - allowed)
    if extra:
        raise ValueError(f"不支持的参数：{', '.join(map(str, extra))}")
    missing = sorted(required - payload.keys())
    if missing:
        raise ValueError(f"缺少参数：{', '.join(missing)}")


def _number(payload: dict, key: str, default: float | None, low: float, high: float) -> float | None:
    if key not in payload:
        return default
    value = payload[key]
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        raise ValueError(f"参数 {key} 必须是数字")
    if not low <= value <= high:
        raise ValueError(f"参数 {key} 必须在 {low:g}–{high:g} 之间")
    return float(value)


def _name(payload: dict, key: str) -> str:
    value = payload[key]
    if not isinstance(value, str) or not value or len(value) > 256:
        raise ValueError(f"参数 {key} 必须是模型名称")
    return value


def _frame_id(payload: dict) -> str | None:
    if "frameId" not in payload:
        return None
    value = payload["frameId"]
    if not isinstance(value, str) or not 1 <= len(value) <= 128:
        raise ValueError("Invalid frameId")
    return value


def _device_id(payload: dict) -> str:
    value = payload["deviceId"]
    if not isinstance(value, str) or not value or len(value) > 256:
        raise ValueError("Invalid deviceId")
    return value


def _thresholds(payload: dict) -> Thresholds:
    return Thresholds(
        min_confidence=_number(payload, "minConfidence", 0.5, 0, 1),
        min_margin=_number(payload, "minMargin", 0.1, 0, 1),
        pad=_number(payload, "pad", None, 0, 0.3),
        crop_top=_number(payload, "cropTop", None, 0.1, 1),
    )


CLOCK_REGION_IDS = ("self", "up", "down")


def clock_regions(value) -> dict[str, tuple[float, float, float, float]]:
    """用户标的闹钟区域：``[{id: self|up|down, x, y, width, height}]``，归一化坐标，最多 3 个。"""
    if not isinstance(value, list) or len(value) > len(CLOCK_REGION_IDS):
        raise ValueError("clockRegions 最多 3 个")
    result: dict[str, tuple[float, float, float, float]] = {}
    for region in value:
        if not isinstance(region, dict) or set(region) != {"id", "x", "y", "width", "height"}:
            raise ValueError("闹钟区域字段无效")
        ident = region["id"]
        if ident not in CLOCK_REGION_IDS or ident in result:
            raise ValueError("闹钟区域 id 无效或重复")
        x, y, width, height = (_number(region, key, None, 0, 1) for key in ("x", "y", "width", "height"))
        if width <= 0 or height <= 0 or x + width > 1 or y + height > 1:
            raise ValueError("闹钟区域超出画面")
        result[ident] = (x, y, width, height)
    return result

def parse_detect_classify(payload: dict) -> DetectClassifyRequest:
    _check_keys(payload, DETECT_CLASSIFY_KEYS, {"deviceId", "locatorModel", "classifierModel"})
    if "regions" in payload:
        try:
            rois = regions(payload["regions"])
        except ValueError as exc:
            raise ValueError(f"区域参数无效：{exc}") from exc
    else:
        rois = [("hand", 0.0, 0.0, 1.0, 1.0)]  # 不传区域 = 整帧一个区域
    try:
        clocks = clock_regions(payload.get("clockRegions", []))
    except ValueError as exc:
        raise ValueError(f"闹钟区域参数无效：{exc}") from exc
    imgsz = payload.get("imgsz", 640)
    if type(imgsz) is not int or imgsz not in IMGSZ_CHOICES:
        raise ValueError(f"参数 imgsz 只能是 {'/'.join(map(str, IMGSZ_CHOICES))}")
    return DetectClassifyRequest(
        device_id=_device_id(payload),
        locator_model=_name(payload, "locatorModel"),
        classifier_model=_name(payload, "classifierModel"),
        rois=rois,
        locator_confidence=_number(payload, "locatorConfidence", 0.25, 0, 1),
        iou=_number(payload, "iou", 0.5, 0.1, 0.9),
        imgsz=imgsz,
        thresholds=_thresholds(payload),
        frame_id=_frame_id(payload),
        clock_regions=clocks,
    )


def parse_classify(payload: dict) -> ClassifyRequest:
    _check_keys(payload, CLASSIFY_KEYS, {"deviceId", "classifierModel", "boxes"})
    items = payload["boxes"]
    if not isinstance(items, list) or not 1 <= len(items) <= MAX_CLASSIFY_BOXES:
        raise ValueError(f"boxes 必须包含 1–{MAX_CLASSIFY_BOXES} 个框")
    boxes = []
    for position, item in enumerate(items, 1):
        if not isinstance(item, dict) or set(item) - BOX_KEYS or not {"x", "y", "width", "height"} <= item.keys():
            raise ValueError(f"第 {position} 个框字段无效（需要 x、y、width、height，可选 regionId）")
        region_id = item.get("regionId", "hand")
        if not isinstance(region_id, str) or region_id not in REGION_IDS:
            raise ValueError(f"第 {position} 个框的 regionId 无效")
        values = []
        for key in ("x", "y", "width", "height"):
            value = item[key]
            if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
                raise ValueError(f"第 {position} 个框的 {key} 必须是数字")
            if abs(value) > MAX_COORDINATE:
                raise ValueError(f"第 {position} 个框的 {key} 超出范围")
            values.append(float(value))
        if values[2] <= 0 or values[3] <= 0:
            raise ValueError(f"第 {position} 个框的 width/height 必须大于 0")
        boxes.append((region_id, *values))
    return ClassifyRequest(
        device_id=_device_id(payload),
        classifier_model=_name(payload, "classifierModel"),
        boxes=boxes,
        thresholds=_thresholds(payload),
        frame_id=_frame_id(payload),
    )


# ---- 框几何 / 去重 ------------------------------------------------------------------------------


def _corners(item: dict) -> tuple[float, float, float, float]:
    box = item["box"]
    return box["x"], box["y"], box["x"] + box["width"], box["y"] + box["height"]


def overlap(a: dict, b: dict) -> tuple[float, float]:
    """(IoU, 交集 / 较小框面积)。"""
    ax1, ay1, ax2, ay2 = _corners(a)
    bx1, by1, bx2, by2 = _corners(b)
    inter = max(0.0, min(ax2, bx2) - max(ax1, bx1)) * max(0.0, min(ay2, by2) - max(ay1, by1))
    area_a, area_b = (ax2 - ax1) * (ay2 - ay1), (bx2 - bx1) * (by2 - by1)
    union = area_a + area_b - inter
    smaller = min(area_a, area_b)
    return (inter / union if union > 0 else 0.0), (inter / smaller if smaller > 0 else 0.0)


def merge_located(located: list[dict], iou: float) -> list[dict]:
    """定位框去重（整帧坐标；入参里同一区域的框是连续的，区域按请求顺序）。

    1. 区域内类别无关 NMS（多类检测器同一目标可能出多个类别的框）；
    2. 跨区域：靠前的区域优先，后面区域里与已保留框 IoU ≥ iou 或几乎被包含的框丢弃。
    返回的顺序：区域按请求顺序，区域内按 x、y 升序（手牌从左到右）。
    """
    groups: dict[str, list[dict]] = {}
    for item in located:
        groups.setdefault(item["regionId"], []).append(item)
    kept: list[dict] = []
    for group in groups.values():
        survivors: list[dict] = []
        for item in sorted(group, key=lambda it: -it["confidence"]):
            if all(overlap(item, s)[0] < iou for s in survivors):
                survivors.append(item)
        earlier = list(kept)
        for item in sorted(survivors, key=lambda it: (it["box"]["x"], it["box"]["y"])):
            if not any(_same_target(item, prior, iou) for prior in earlier):
                kept.append(item)
    return kept


def _same_target(a: dict, b: dict, iou: float) -> bool:
    ratio, contained = overlap(a, b)
    return ratio >= iou or contained >= CONTAINED_RATIO


def clamp_box(
    box: tuple[float, float, float, float], width: int, height: int
) -> tuple[float, float, float, float] | None:
    """夹到图内；夹完没有面积返回 None。"""
    x, y, w, h = box
    x1, y1 = max(0.0, x), max(0.0, y)
    x2, y2 = min(float(width), x + w), min(float(height), y + h)
    if x2 <= x1 or y2 <= y1:
        return None
    return x1, y1, x2 - x1, y2 - y1


# ---- 批量分类 + 阈值过滤 --------------------------------------------------------------------------


def classify_items(
    classifier: ClassifierModel,
    frame,
    items: list[dict],
    thresholds: Thresholds,
    *,
    source: str,
    cancel=None,
) -> Outcome:
    """对 ``items``（每项含 regionId、整帧像素 box，可含 locatorConfidence）分批分类并过滤。

    输出顺序 = 输入顺序；每个检测只带 ``label/confidence/regionId/box/source/margin/classIndex``
    （有定位置信度时再加 ``locatorConfidence``，有 ``index`` 时原样带回）。
    """
    detections: list[dict[str, Any]] = []
    ambiguous = rejected = 0
    started = time.perf_counter()
    for start in range(0, len(items), MAX_BATCH):
        check_cancel(cancel)
        chunk = items[start : start + MAX_BATCH]
        results = classifier.classify_boxes(
            frame,
            [(it["box"]["x"], it["box"]["y"], it["box"]["width"], it["box"]["height"]) for it in chunk],
            pad=thresholds.pad,
            crop_top=thresholds.crop_top,
        )
        check_cancel(cancel)
        for item, result in zip(chunk, results, strict=True):
            if result.confidence < thresholds.min_confidence:
                rejected += 1
                continue
            if thresholds.min_margin > 0 and result.margin < thresholds.min_margin:
                ambiguous += 1
                continue
            entry: dict[str, Any] = {
                "label": result.label,
                "confidence": result.confidence,
                "regionId": item["regionId"],
                "box": dict(item["box"]),
                "source": source,
                "margin": result.margin,
                "classIndex": result.index,
            }
            if "locatorConfidence" in item:
                entry["locatorConfidence"] = item["locatorConfidence"]
            if "index" in item:
                entry["index"] = item["index"]
            detections.append(entry)
    return Outcome(detections[:MAX_DETECTIONS], ambiguous, rejected, (time.perf_counter() - started) * 1000)
