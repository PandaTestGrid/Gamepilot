"""同尺度、同方向的小地图定位；无纹理或存在分离的竞争峰时拒绝猜坐标。"""

from __future__ import annotations

from dataclasses import dataclass

import cv2
import numpy as np

MIN_SCORE = 0.5
MIN_TEMPLATE_SIDE = 16
# Adjacent response pixels represent the same match, not independent candidates.
MIN_PEAK_MARGIN = 0.05
MIN_TEXTURE_STD = 2.0


@dataclass(frozen=True)
class Pose:
    x: float
    y: float
    score: float


def _gray(raw: object) -> np.ndarray | None:
    if not isinstance(raw, np.ndarray) or raw.dtype != np.uint8 or raw.size == 0:
        return None
    if raw.ndim == 2:
        return raw
    if raw.ndim == 3 and raw.shape[2] == 3:
        return cv2.cvtColor(raw, cv2.COLOR_BGR2GRAY)
    return None


def locate(map_image_bgr: np.ndarray, minimap_bgr: np.ndarray) -> Pose | None:
    """返回匹配区域中心；无效数据、常量图和重复地图区域均返回 None。"""
    map_gray, template = _gray(map_image_bgr), _gray(minimap_bgr)
    if map_gray is None or template is None:
        return None
    height, width = template.shape
    map_height, map_width = map_gray.shape
    if min(height, width) < MIN_TEMPLATE_SIDE or height > map_height or width > map_width:
        return None
    # CCOEFF_NORMED reports perfect matches for constant templates in OpenCV.
    if float(template.std()) < MIN_TEXTURE_STD or float(map_gray.std()) < MIN_TEXTURE_STD:
        return None
    response = cv2.matchTemplate(map_gray, template, cv2.TM_CCOEFF_NORMED)
    response = np.nan_to_num(response, nan=-1.0, posinf=-1.0, neginf=-1.0)
    _, score, _, location = cv2.minMaxLoc(response)
    if float(score) < MIN_SCORE:
        return None
    # Ignore only the local correlation lobe; a distant comparable peak is ambiguous.
    competitors = response.copy()
    x, y = location
    exclusion = max(2, min(height, width) // 8)
    competitors[max(0, y - exclusion) : y + exclusion + 1, max(0, x - exclusion) : x + exclusion + 1] = -1
    if float(competitors.max()) >= float(score) - MIN_PEAK_MARGIN:
        return None
    patch = map_gray[y : y + height, x : x + width]
    if float(patch.std()) < MIN_TEXTURE_STD:
        return None
    return Pose(x=float(x) + width / 2.0, y=float(y) + height / 2.0, score=float(score))


__all__ = ["MIN_SCORE", "Pose", "locate"]
