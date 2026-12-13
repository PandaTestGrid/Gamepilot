"""Floor from depth geometry alone: grown outward from the character's feet.

No class names, no art-style assumptions and no global plane. The floor is the region that
  * is connected to the patch of ground at the feet,
  * has no sharp depth change inside it (an object or wall boundary stops the growth), and
  * gets closer toward the bottom of the image (a vertical surface does not).
How steeply it must get closer is measured from the feet patch every frame, so a different camera
pitch, a slope or a turned view recalibrates itself instead of breaking a stored constant.

Depth is the relative disparity of the depth model (1 near, 0 far, normalized per frame), so only
gradients and connectivity are used, never absolute values. Image units are normalized to a
115-row, 256-column depth map, the size the thresholds were set on.
"""
from __future__ import annotations

import cv2
import numpy as np

REFERENCE_ROWS = 115
REFERENCE_COLUMNS = 256
BLUR_SIGMA = 1.2
GRADIENT_SPAN = 6                 # rows/columns each gradient is measured over
EDGE = 0.0158                     # departure from the floor''s own gradient that counts as an object boundary
SLOPE_FRACTION = 0.45             # a floor pixel must slope at least this much of the feet patch's slope
SLOPE_FLOOR = 0.0005              # never accept less than this: below it nothing is distinguishable from a wall
SLOPE_CEILING = 0.0030
MIN_PATCH_SAMPLES = 30


def _gradients(depth: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """(vertical, horizontal) disparity change per pixel, normalized to the reference depth size."""
    rows, columns = depth.shape
    smooth = cv2.GaussianBlur(depth.astype(np.float32), (0, 0), BLUR_SIGMA).astype(np.float64)
    span = GRADIENT_SPAN
    gy = np.zeros_like(smooth)
    gx = np.zeros_like(smooth)
    gy[span // 2:-(span // 2)] = (smooth[span:] - smooth[:-span]) / span
    gx[:, span // 2:-(span // 2)] = (smooth[:, span:] - smooth[:, :-span]) / span
    return gy * rows / REFERENCE_ROWS, gx * columns / REFERENCE_COLUMNS


def _patch(feet: tuple[float, float], rows: int, columns: int) -> tuple[slice, slice]:
    """Ground right at and just below the feet: above them is the character, not the floor."""
    fy, fx = feet[1] * rows, feet[0] * columns
    return (slice(max(0, int(fy - 0.02 * rows)), min(rows, int(fy + 0.07 * rows) + 1)),
            slice(max(0, int(fx - 0.06 * columns)), min(columns, int(fx + 0.06 * columns) + 1)))


def grow_floor(depth: np.ndarray, feet: tuple[float, float]) -> np.ndarray:
    """Bool [rows, columns]: the walkable surface connected to the feet; all False when it cannot be found."""
    if depth.ndim != 2 or depth.size == 0 or not np.isfinite(depth).all():
        return np.zeros(depth.shape if depth.ndim == 2 else (0, 0), bool)
    rows, columns = depth.shape
    gy, gx = _gradients(depth)
    window = _patch(feet, rows, columns)
    patch = gy[window]
    patch = patch[patch > 0]
    if patch.size < MIN_PATCH_SAMPLES:
        return np.zeros((rows, columns), bool)   # nothing that looks like floor at the feet: say so, do not guess
    slope = float(np.median(patch))              # how fast this floor gets closer per row, right now
    # A planar floor has a constant gradient, so a boundary is where the gradient departs from the
    # floor's own: an absolute threshold would call a steeply viewed floor "all boundary".
    edge = np.hypot(gx, gy - slope) > EDGE
    slope_min = float(np.clip(SLOPE_FRACTION * slope, SLOPE_FLOOR, SLOPE_CEILING))
    candidate = (gy > slope_min) & ~edge
    seeds = np.zeros((rows, columns), bool)
    seeds[window] = True
    _count, labels = cv2.connectedComponents(candidate.astype(np.uint8), connectivity=4)
    touching = np.unique(labels[seeds & candidate])
    return np.isin(labels, touching[touching > 0])
