"""小地图选区：RPC 传入的归一化 `[x, y, w, h]` 的校验与裁剪。"""

from __future__ import annotations

import math

import numpy as np

from .processing import ensure_bgr8

#: 选区任一边的最小归一化长度
MIN_ROI_SIZE = 0.02

Roi = tuple[float, float, float, float]


def parse_roi(raw: object) -> Roi:
    """校验归一化 ROI；非法或太小抛可直接展示的中文错误。"""
    numbers = _numbers(raw)
    if numbers is None:
        raise ValueError("小地图选区无效，请在画面内重新框选")
    x, y, width, height = numbers
    if x < 0 or y < 0 or width <= 0 or height <= 0 or x + width > 1.000001 or y + height > 1.000001:
        raise ValueError("小地图选区无效，请在画面内重新框选")
    if width < MIN_ROI_SIZE or height < MIN_ROI_SIZE:
        raise ValueError("小地图选区太小，请重新框选")
    return (x, y, min(width, 1.0 - x), min(height, 1.0 - y))


def _numbers(raw: object) -> Roi | None:
    if not isinstance(raw, (list, tuple)) or len(raw) != 4:
        return None
    values: list[float] = []
    for item in raw:
        if isinstance(item, bool) or not isinstance(item, (int, float)):
            return None
        number = float(item)
        if not math.isfinite(number):
            return None
        values.append(number)
    return (values[0], values[1], values[2], values[3])


def crop_roi(image: np.ndarray, roi: Roi) -> np.ndarray | None:
    """按归一化 ROI 裁剪 BGR 帧；裁出空图返回 None。"""
    frame = ensure_bgr8(image)
    height, width = frame.shape[:2]
    x, y, roi_width, roi_height = roi
    left = max(0, min(width - 1, round(x * width)))
    top = max(0, min(height - 1, round(y * height)))
    right = max(left + 1, min(width, round((x + roi_width) * width)))
    bottom = max(top + 1, min(height, round((y + roi_height) * height)))
    crop = frame[top:bottom, left:right]
    return None if crop.size == 0 else np.ascontiguousarray(crop)


__all__ = ["MIN_ROI_SIZE", "Roi", "crop_roi", "parse_roi"]
