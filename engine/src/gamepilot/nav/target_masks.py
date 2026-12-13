"""Validated immutable target exclusion rectangles and placement-score masking."""
from __future__ import annotations

import math

import numpy as np

Rect = tuple[float, float, float, float]


def parse_exclude_regions(raw: object) -> tuple[Rect, ...]:
    """The wire format is strictly an array of at most 32 normalized rectangles."""
    if not isinstance(raw, list) or len(raw) > 32:
        raise ValueError("excludeRegions 必须是最多 32 个矩形的数组")
    result = []
    for rect in raw:
        if not isinstance(rect, list) or len(rect) != 4:
            raise ValueError("excludeRegions 矩形必须是 [x,y,width,height]")
        values = []
        for value in rect:
            if type(value) not in (int, float):
                raise ValueError("excludeRegions 必须包含有限数字")
            try:
                number = float(value)
            except OverflowError as error:
                raise ValueError("excludeRegions 必须包含有限数字") from error
            if not math.isfinite(number) or not 0 <= number <= 1:
                raise ValueError("excludeRegions 必须是画面内非空矩形")
            values.append(number)
        x, y, w, h = values
        if w <= 0 or h <= 0 or x + w > 1 or y + h > 1:
            raise ValueError("excludeRegions 必须是画面内非空矩形")
        result.append((x, y, w, h))
    return tuple(result)


def mask_placements(scores: np.ndarray, width: int, height: int,
                    frame_shape: tuple[int, int], regions: tuple[Rect, ...]) -> bool:
    """Suppress placements, not image pixels; touching edges have no overlap."""
    if not regions:
        return bool(scores.size)
    frame_h, frame_w = frame_shape
    columns = np.arange(scores.shape[1])
    rows = np.arange(scores.shape[0])
    xs, right = columns / frame_w, (columns + width) / frame_w
    ys, bottom = rows / frame_h, (rows + height) / frame_h
    available = np.ones(scores.shape, dtype=bool)
    for x, y, w, h in regions:
        overlap_x = (xs < x + w) & (right > x)
        overlap_y = (ys < y + h) & (bottom > y)
        available &= ~(overlap_y[:, None] & overlap_x[None, :])
    scores[~available] = -np.inf
    return bool(available.any())
