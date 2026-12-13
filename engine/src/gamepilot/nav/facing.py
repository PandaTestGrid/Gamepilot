"""小地图朝向：颜色或双极性阈值提取轮廓，几何筛选三角/凹箭头。

搜索范围由 anchor、radius、arrow_roi 和 polygon 共同限制；拒绝圆形、
双头/对称标记、截断轮廓、低对比和相近竞争候选。角度为 0°=北、顺时针。
此启发式只接受有明确尖端的形状，不保证识别任意游戏中的箭头样式。
"""

from __future__ import annotations

import math
from dataclasses import dataclass

import cv2
import numpy as np

#: 搜索半径（相对短边）允许范围：只看中心这一圈
MIN_RADIUS = 0.06
MAX_RADIUS = 0.5
#: 箭头轮廓的最小面积（像素）
MIN_AREA = 12
#: 颜色提示的默认容差（RGB 欧氏距离）
DEFAULT_TOLERANCE = 60
#: 候选亮度分位点：箭头一般落在最亮的那几档里
BRIGHT_PERCENTILES = (88.0, 92.0, 95.0, 97.0, 99.0)


@dataclass(frozen=True)
class Facing:
    """结果：`angle` 是校正后的最终角度，`raw` 是没加偏移的原始角度。

    `tip` / `centroid` 是裁出来的小地图里的归一化坐标，用来在界面上标出「我选的哪一头」。
    """

    angle: float
    raw: float
    pixels: int
    area: float
    tip: tuple[float, float]
    centroid: tuple[float, float]
    bbox: tuple[float, float, float, float]


@dataclass(frozen=True)
class FacingConfig:
    """朝向配置：`color` 是可选的箭头颜色提示；不给就用 Otsu 自动二值化。"""

    color: tuple[int, int, int] | None = None
    radius: float = 0.2
    offset: float = 0.0
    clockwise: bool = True
    tolerance: int = DEFAULT_TOLERANCE
    min_area: int = MIN_AREA
    #: 朝向自己的框选（归一化 [x, y, w, h]）；没框就没法裁小地图
    roi: tuple[float, float, float, float] | None = None
    #: 可选的箭头矩形（相对朝向 ROI 归一化 [x, y, w, h]）；只在其中找轮廓
    arrow_roi: tuple[float, float, float, float] | None = None
    #: 你点选的那个箭头的位置（相对裁出来的小地图 0..1）；None = 用画面正中
    anchor: tuple[float, float] | None = None
    #: 可选的归一化搜索多边形。
    polygon: tuple[tuple[float, float], ...] | None = None

    @property
    def configured(self) -> bool:
        # 轮廓法不强制标颜色，但必须先框选小地图
        return self.roi is not None

    def to_dict(self) -> dict[str, object]:
        return {
            "color": list(self.color) if self.color else None,
            "radius": self.radius,
            "offset": self.offset,
            "clockwise": self.clockwise,
            "tolerance": self.tolerance,
            "min_area": self.min_area,
            "roi": list(self.roi) if self.roi else None,
            "arrowRoi": list(self.arrow_roi) if self.arrow_roi else None,
            "anchor": list(self.anchor) if self.anchor else None,
            "roiPolygon": [list(point) for point in self.polygon] if self.polygon else None,
        }

    @classmethod
    def from_dict(cls, raw: object) -> FacingConfig:
        source = raw if isinstance(raw, dict) else {}
        radius = _number(source.get("radius"), 0.2)
        offset = _number(source.get("offset"), 0.0)
        tolerance = round(_number(source.get("tolerance"), DEFAULT_TOLERANCE))
        min_area = round(_number(source.get("min_area"), MIN_AREA))
        return cls(
            color=_color(source.get("color")),
            radius=min(MAX_RADIUS, max(MIN_RADIUS, radius)),
            offset=max(-180.0, min(180.0, offset)),
            clockwise=source.get("clockwise") is not False,
            tolerance=max(1, min(200, tolerance)),
            min_area=max(4, min(5000, min_area)),
            roi=_roi(source.get("roi")),
            arrow_roi=_roi(source.get("arrowRoi")),
            anchor=_anchor(source.get("anchor")),
            polygon=_polygon(source.get("roiPolygon") if "roiPolygon" in source else source.get("polygon")),
        )


def _finite(raw: object) -> bool:
    if isinstance(raw, bool) or not isinstance(raw, (int, float)):
        return False
    try:
        return math.isfinite(raw)
    except (OverflowError, ValueError):
        return False


def _number(raw: object, default: float) -> float:
    if isinstance(raw, bool) or not isinstance(raw, (int, float)):
        return default
    try:
        value = float(raw)
    except (OverflowError, ValueError):
        return default
    return value if math.isfinite(value) else default


def _roi(raw: object) -> tuple[float, float, float, float] | None:
    if not isinstance(raw, (list, tuple)) or len(raw) != 4:
        return None
    values: list[float] = []
    for item in raw:
        if not _finite(item):
            return None
        values.append(float(item))
    x, y, width, height = values
    if width <= 0 or height <= 0:
        return None
    right, bottom = min(1.0, x + width), min(1.0, y + height)
    x, y = max(0.0, x), max(0.0, y)
    if right <= x or bottom <= y:
        return None
    return (x, y, round(right - x, 12), round(bottom - y, 12))


def _anchor(raw: object) -> tuple[float, float] | None:
    if not isinstance(raw, (list, tuple)) or len(raw) != 2:
        return None
    values: list[float] = []
    for item in raw:
        if not _finite(item):
            return None
        values.append(float(item))
    return (min(1.0, max(0.0, values[0])), min(1.0, max(0.0, values[1])))


def _color(raw: object) -> tuple[int, int, int] | None:
    if not isinstance(raw, (list, tuple)) or len(raw) != 3:
        return None
    values: list[int] = []
    for item in raw:
        if not _finite(item):
            return None
        values.append(max(0, min(255, round(item))))
    return (values[0], values[1], values[2])


def _polygon(raw: object) -> tuple[tuple[float, float], ...] | None:
    if not isinstance(raw, (list, tuple)) or not 3 <= len(raw) <= 256:
        return None
    points = []
    for point in raw:
        parsed = _anchor(point)
        if parsed is None or tuple(point) != parsed:
            return None
        points.append(parsed)
    polygon = np.array(points, dtype=np.float32)
    if abs(cv2.contourArea(polygon)) < 1e-6:
        return None
    return tuple(points)


def _image(raw: object) -> np.ndarray | None:
    if not isinstance(raw, np.ndarray) or raw.dtype != np.uint8 or raw.size == 0:
        return None
    if raw.ndim == 2:
        return raw
    if raw.ndim == 3 and raw.shape[2] == 3:
        return raw
    return None


def _tip(contour: np.ndarray, cx: float, cy: float) -> np.ndarray | None:
    """Require a pointed, asymmetric triangle/arrow, not a round marker or bar."""
    perimeter = cv2.arcLength(contour, True)
    if perimeter <= 0:
        return None
    vertices = cv2.approxPolyDP(contour, 0.035 * perimeter, True).reshape(-1, 2).astype(float)
    if not 3 <= len(vertices) <= 7:
        return None
    # Convex polygons with four or more corners are markers, not arrowheads.
    # Concave chevrons/shafted arrows remain supported.
    if len(vertices) > 3 and cv2.isContourConvex(vertices.astype(np.float32)):
        return None
    area = cv2.contourArea(contour)
    if 4 * math.pi * area / perimeter**2 > 0.82:
        return None
    offsets = vertices - [cx, cy]
    lengths = np.linalg.norm(offsets, axis=1)
    order = np.argsort(lengths)
    tip_index = int(order[-1])
    if len(vertices) > 3:
        # A chevron's wings can be farther from its centroid than its nose.
        # Its single inward notch disambiguates the nose from the two wings.
        cross = []
        for index, vertex in enumerate(vertices):
            a = vertex - vertices[index - 1]
            b = vertices[(index + 1) % len(vertices)] - vertex
            cross.append(float(a[0] * b[1] - a[1] * b[0]))
        sign = 1 if sum(value > 0 for value in cross) > len(cross) / 2 else -1
        notches = [index for index, value in enumerate(cross) if value * sign < 0]
        if len(notches) != 1:
            return None
        notch = vertices[notches[0]]
        distances = np.linalg.norm(vertices - notch, axis=1)
        ranked = np.argsort(distances)
        if distances[ranked[-1]] < 1.15 * distances[ranked[-2]]:
            return None
        tip_index = int(ranked[-1])
    # A circle/rectangle/diamond (or a two-ended pointer) has no unique tip.
    elif lengths[tip_index] < 1.06 * lengths[order[-2]]:
        return None
    tip = vertices[tip_index]
    before, after = vertices[(tip_index - 1) % len(vertices)] - tip, vertices[(tip_index + 1) % len(vertices)] - tip
    cosine = float(np.dot(before, after) / max(1e-6, np.linalg.norm(before) * np.linalg.norm(after)))
    if cosine < math.cos(math.radians(85)):
        return None
    _, sides, _ = cv2.minAreaRect(contour)
    if min(sides) <= 0 or max(sides) / min(sides) > 4:
        return None
    return tip


def detect_facing(minimap_bgr: np.ndarray, config: FacingConfig) -> Facing | None:
    """在裁好的小地图里找中心那块轮廓，返回它的朝向。"""
    image = _image(minimap_bgr)
    if image is None:
        return None
    if not isinstance(config, FacingConfig):
        return None
    for value in (config.radius, config.offset, config.tolerance, config.min_area):
        if not _finite(value):
            return None
    for value, parser in (
        (config.color, _color),
        (config.anchor, _anchor),
        (config.roi, _roi),
        (config.arrow_roi, _roi),
        (config.polygon, _polygon),
    ):
        if value is not None and parser(value) is None:
            return None
    config = FacingConfig.from_dict(config.to_dict())
    gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY) if image.ndim == 3 else image
    height, width = gray.shape[:2]
    if min(height, width) < 16:
        return None
    blurred = cv2.GaussianBlur(gray, (3, 3), 0)

    # 可选多边形限制搜索区域；不传时保持原有全图行为。
    polygon_mask: np.ndarray | None = None
    if config.polygon is not None:
        polygon_mask = np.zeros((height, width), dtype=np.uint8)
        points = np.array(
            [[round(x * (width - 1)), round(y * (height - 1))] for x, y in config.polygon],
            dtype=np.int32,
        )
        cv2.fillPoly(polygon_mask, [points], 255)

    if config.arrow_roi is not None:
        roi_mask = np.zeros((height, width), dtype=np.uint8)
        x, y, w, h = config.arrow_roi
        roi_mask[int(y * height) : math.ceil((y + h) * height), int(x * width) : math.ceil((x + w) * width)] = 255
        polygon_mask = roi_mask if polygon_mask is None else cv2.bitwise_and(polygon_mask, roi_mask)

    # 认哪块箭头：优先你点选的位置，没点就是画面正中
    if config.anchor is not None:
        center_x = config.anchor[0] * (width - 1)
        center_y = config.anchor[1] * (height - 1)
    else:
        center_x = (width - 1) / 2.0
        center_y = (height - 1) / 2.0
    radius = max(4.0, min(height, width) * config.radius)
    # 箭头只占小地图很小一块；整幅/大面积轮廓都是背景
    max_area = 0.35 * width * height

    masks: list[np.ndarray] = []
    if config.color is not None and image.ndim == 3:
        rgb = cv2.cvtColor(image, cv2.COLOR_BGR2RGB).astype(np.int16)
        diff = rgb - np.array(config.color, dtype=np.int16)
        distance = np.sqrt(np.sum(diff.astype(np.float32) ** 2, axis=2))
        masks.append((distance <= config.tolerance).astype(np.uint8) * 255)
    if not masks:
        # 多档亮度阈值：箭头通常是小地图里最亮的一小块，但亮度因地图/天气变化，
        # 单用 Otsu 会把大片地形并成一块，所以按分位点取几档都试一遍。
        samples = blurred[polygon_mask > 0] if polygon_mask is not None else blurred.ravel()
        if samples.size == 0 or float(np.ptp(samples)) < 12:
            return None
        otsu, _ = cv2.threshold(samples.reshape(-1, 1), 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)
        masks.extend([(blurred > otsu).astype(np.uint8) * 255, (blurred <= otsu).astype(np.uint8) * 255])
        for percentile in BRIGHT_PERCENTILES:
            for bright in (True, False):
                threshold = float(np.percentile(samples, percentile if bright else 100 - percentile))
                if bright and threshold > float(samples.min()) + 8:
                    masks.append((blurred >= threshold).astype(np.uint8) * 255)
                elif not bright and threshold < float(samples.max()) - 8:
                    masks.append((blurred <= threshold).astype(np.uint8) * 255)

    search_interior = cv2.erode(polygon_mask, np.ones((3, 3), np.uint8)) if polygon_mask is not None else None
    candidates: list[tuple[float, Facing]] = []
    for mask in masks:
        if polygon_mask is not None:
            mask = cv2.bitwise_and(mask, polygon_mask)
        contours, _ = cv2.findContours(mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
        for contour in contours:
            area = float(cv2.contourArea(contour))
            # 多档阈值会把箭头切出很小的亮点；优先完整轮廓，避免亮点被误当成箭头。
            effective_min_area = max(float(config.min_area), min(width, height) * 0.5)
            if area < effective_min_area or area > max_area:
                continue
            left, top, box_width, box_height = cv2.boundingRect(contour)
            if min(box_width, box_height) < 3:
                continue
            moments = cv2.moments(contour)
            if moments["m00"] <= 0:
                continue
            cx = moments["m10"] / moments["m00"]
            cy = moments["m01"] / moments["m00"]
            distance = math.hypot(cx - center_x, cy - center_y)
            # 只认中心附近那一块：箭头就在圆心，别处的是任务标记之类
            if distance > radius:
                continue
            # Clipped contours can turn circles/background into fake arrowheads.
            if left == 0 or top == 0 or left + box_width >= width or top + box_height >= height:
                continue
            if search_interior is not None:
                coords = contour.reshape(-1, 2)
                if np.any(search_interior[coords[:, 1], coords[:, 0]] == 0):
                    continue
            tip = _tip(contour, cx, cy)
            if tip is None:
                continue
            if config.color is None:
                component = np.zeros_like(gray)
                cv2.drawContours(component, [contour], -1, 255, -1)
                ring = cv2.dilate(component, np.ones((7, 7), np.uint8)) > component
                interior = gray[component > 0]
                surround = gray[ring]
                if surround.size == 0 or abs(float(np.median(interior)) - float(np.median(surround))) < 20:
                    continue
                # Reject thresholds that glue dim terrain onto a bright marker.
                contrast = abs(interior.astype(float) - float(np.median(surround)))
                if float(np.mean(contrast >= 20)) < 0.85:
                    continue
            points = contour.reshape(-1, 2)
            raw = math.degrees(math.atan2(float(tip[0] - cx), float(cy - tip[1])))
            oriented = raw if config.clockwise else -raw
            angle = (oriented + config.offset) % 360.0
            tip_x = float(tip[0]) / max(1, width - 1)
            tip_y = float(tip[1]) / max(1, height - 1)
            candidate = Facing(
                angle=round(angle, 1),
                raw=round(oriented % 360.0, 1),
                pixels=int(points.shape[0]),
                area=round(area, 1),
                tip=(round(tip_x, 4), round(tip_y, 4)),
                centroid=(round(cx / max(1, width - 1), 4), round(cy / max(1, height - 1), 4)),
                bbox=(
                    round(left / max(1, width), 4),
                    round(top / max(1, height), 4),
                    round(box_width / max(1, width), 4),
                    round(box_height / max(1, height), 4),
                ),
            )
            candidates.append((distance, candidate))

    if not candidates:
        return None
    candidates.sort(key=lambda item: item[0])
    distance, best = candidates[0]
    for other_distance, other in candidates[1:]:
        separation = math.hypot(
            (best.centroid[0] - other.centroid[0]) * width, (best.centroid[1] - other.centroid[1]) * height
        )
        angle_gap = abs((best.raw - other.raw + 180) % 360 - 180)
        if separation < 4:
            if angle_gap > 35:
                return None
            continue  # Same arrow across threshold levels.
        if other_distance - distance <= 2:
            return None  # Equally plausible distinct arrows: do not guess.
    return best


__all__ = [
    "BRIGHT_PERCENTILES",
    "DEFAULT_TOLERANCE",
    "MAX_RADIUS",
    "MIN_AREA",
    "MIN_RADIUS",
    "Facing",
    "FacingConfig",
    "detect_facing",
]
