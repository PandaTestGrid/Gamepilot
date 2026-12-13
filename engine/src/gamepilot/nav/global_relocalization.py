"""Bounded canvas-wide translation proposals, never registration acceptance.

The caller must apply its normal strict native-pixel and ambiguity gates to every
returned position. In particular, correlation of smooth or repeated content is
not evidence that a proposal is the correct placement.
"""
from __future__ import annotations

from collections.abc import Callable
from math import ceil, floor, sqrt

import cv2
import numpy as np

MAX_SOURCE_PIXELS = 128_000_000
MAX_COARSE_SIDE = 2048
MAX_COARSE_PIXELS = 4_000_000
MAX_PROPOSALS = 8
MIN_CORRELATION = 0.5
MIN_TEMPLATE_SIDE = 16
MAX_REFINE_RADIUS = 64


def _covered_grid(
    seen: np.ndarray, shape: tuple[int, int], cancelled: Callable[[], bool],
) -> np.ndarray | None:
    """Conservatively reduce coverage without copying the native canvas.

    Each destination cell includes every native pixel touched by its area-resize
    footprint. Reduction temporaries are only a native row and the bounded grid.
    """
    height, width = shape
    native_h, native_w = seen.shape
    starts = np.floor(np.arange(width) * native_w / width).astype(np.intp)
    ends = np.ceil(np.arange(1, width + 1) * native_w / width).astype(np.intp)
    covered = np.empty(shape, dtype=np.uint8)
    for y in range(height):
        if cancelled():
            return None
        y0 = floor(y * native_h / height)
        y1 = ceil((y + 1) * native_h / height)
        row = np.all(seen[y0:y1], axis=0)
        covered[y] = np.logical_and.reduceat(row, starts) & row[ends - 1]
    return covered


def _mask_uncovered(scores: np.ndarray, coverage: np.ndarray, shape: tuple[int, int]) -> None:
    """Mask candidate top-lefts using a bounded coverage integral image."""
    height, width = shape
    integral = cv2.integral(coverage, sdepth=cv2.CV_64F)
    counts = (integral[height:, width:] - integral[:-height, width:]
              - integral[height:, :-width] + integral[:-height, :-width])
    scores[counts != height * width] = -1
    scores[~np.isfinite(scores)] = -1


def _refine(
    old: np.ndarray, seen: np.ndarray, new: np.ndarray, center: tuple[int, int],
    radius: int, cancelled: Callable[[], bool],
) -> tuple[int, int] | None:
    height, width = new.shape
    x, y = center
    x0, y0 = max(0, x - radius), max(0, y - radius)
    x1 = min(old.shape[1] - width, x + radius)
    y1 = min(old.shape[0] - height, y + radius)
    if x1 < x0 or y1 < y0 or cancelled():
        return None
    region = np.s_[y0:y1 + height, x0:x1 + width]
    scores = cv2.matchTemplate(old[region], new, cv2.TM_CCOEFF_NORMED)
    if cancelled():
        return None
    # Only the local ROI is converted, never the full native coverage canvas.
    coverage = (seen[region] != 0).astype(np.uint8)
    _mask_uncovered(scores, coverage, new.shape)
    _, score, _, point = cv2.minMaxLoc(scores)
    if score < MIN_CORRELATION or cancelled():
        return None
    position = (x0 + point[0], y0 + point[1])
    px, py = position
    if not np.all(seen[py:py + height, px:px + width]):
        return None
    return position


def global_template_translations(
    old: np.ndarray, seen: np.ndarray, new: np.ndarray, *,
    cancelled: Callable[[], bool] | None = None,
) -> list[tuple[int, int]]:
    """Return up to eight fully observed native translation proposals.

    Inputs are grayscale uint8 images and a same-size old coverage mask. A common
    downsample bounds coarse work to 2048 per side and four million pixels;
    templates shrinking below 16 pixels on either axis are deliberately skipped.
    Native refinement searches at most 64 pixels around each coarse peak. There
    is no motion prediction or acceptance decision here. Cancellation discards
    all partial results; OpenCV calls themselves cannot be interrupted.
    """
    stop = cancelled if cancelled is not None else lambda: False
    if stop():
        return []
    if (old.ndim != 2 or new.ndim != 2 or seen.shape != old.shape
            or old.dtype != np.uint8 or new.dtype != np.uint8):
        return []
    if not old.size or not new.size or old.size > MAX_SOURCE_PIXELS:
        return []
    if any(n > o for n, o in zip(new.shape, old.shape, strict=True)):
        return []
    scale = min(1., MAX_COARSE_SIDE / max(old.shape), sqrt(MAX_COARSE_PIXELS / old.size))
    coarse_shape = tuple(max(1, floor(side * scale)) for side in old.shape)
    template_shape = tuple(floor(side * scale) for side in new.shape)
    if min(template_shape) < MIN_TEMPLATE_SIDE:
        return []
    small_old = cv2.resize(old, coarse_shape[::-1], interpolation=cv2.INTER_AREA) if scale < 1 else old
    if stop():
        return []
    small_new = cv2.resize(new, template_shape[::-1], interpolation=cv2.INTER_AREA) if scale < 1 else new
    coverage = _covered_grid(seen, coarse_shape, stop)
    if coverage is None or stop():
        return []
    scores = cv2.matchTemplate(small_old, small_new, cv2.TM_CCOEFF_NORMED)
    if stop():
        return []
    _mask_uncovered(scores, coverage, template_shape)
    radius = min(MAX_REFINE_RADIUS, ceil(1 / scale) + 2)
    # Suppress each peak's local basin, not other repeated regions elsewhere on
    # the canvas. Every retained peak goes through the same native refinement.
    separation = max(2, min(template_shape) // 4)
    proposals: list[tuple[int, int]] = []
    for _ in range(MAX_PROPOSALS):
        if stop():
            return []
        _, score, _, (x, y) = cv2.minMaxLoc(scores)
        if score < MIN_CORRELATION:
            break
        scores[max(0, y - separation):y + separation + 1,
               max(0, x - separation):x + separation + 1] = -1
        center = (round(x * old.shape[1] / coarse_shape[1]), round(y * old.shape[0] / coarse_shape[0]))
        proposal = _refine(old, seen, new, center, radius, stop)
        if proposal is not None and proposal not in proposals:
            proposals.append(proposal)
    return [] if stop() else proposals
