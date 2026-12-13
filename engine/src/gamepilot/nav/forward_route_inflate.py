"""Clearance inflation of the unsafe grid (rectangle-distance dilation, numpy)."""
from __future__ import annotations

import numpy as np


def inflate(unsafe: np.ndarray, sx: float, sy: float, radius: float) -> np.ndarray:
    """Safe grid from the unsafe grid ``[h, w]``.

    A cell stays safe only when every unsafe cell is farther than ``radius`` source pixels, where the
    distance between two cells is measured between their rectangles (a neighbouring cell has distance 0).
    With a positive radius the outer ring of cells closer than ``radius`` to the image border is unsafe.
    """
    if radius == 0:
        return ~unsafe
    height, width = unsafe.shape
    columns = np.arange(width, dtype=np.float64)
    near_left = np.maximum.accumulate(np.where(unsafe, columns, -np.inf), axis=1)
    near_right = np.minimum.accumulate(np.where(unsafe, columns, np.inf)[:, ::-1], axis=1)[:, ::-1]
    distance = np.minimum(columns - near_left, near_right - columns)
    with np.errstate(invalid="ignore"):
        horizontal = np.square(np.maximum(0.0, distance - 1) * sx)
    rows = np.arange(height, dtype=np.float64)
    weight = np.square(np.maximum(0.0, np.abs(rows[:, None] - rows[None, :]) - 1) * sy)
    nearest = (horizontal[None, :, :] + weight[:, :, None]).min(axis=1)
    x = np.arange(width)[None, :]
    y = np.arange(height)[:, None]
    margin = np.minimum(np.minimum(x * sx, (width - x - 1) * sx), np.minimum(y * sy, (height - y - 1) * sy))
    return (margin >= radius) & (nearest > radius**2)
