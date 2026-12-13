"""Deterministic native-resolution binary filters, preserving coverage and locks.

The ordered pipeline is median, opening, closing, small walkable removal,
small blocked removal, bounded hole filling, then erosion. Binary foreground
is state 2; state 1 is background, and state 0 is never writable. Morphology
uses square (2*r+1) kernels, zero morphology borders (median replicates),
4-connected walkable components and 8-connected blocked components.
"""
from __future__ import annotations

import math
from typing import Any

import cv2
import numpy as np

from .canvas import MAX_PIXELS, MAX_SIDE

TILE_SIDE = 1024
_LIMITS = {
    "medianRadius": 3,
    "openRadius": 16,
    "closeRadius": 16,
    "minWalkableArea": 1_000_000,
    "minBlockedArea": 1_000_000,
    "fillHoleArea": 1_000_000,
    "erodeRadius": 64,
}


def normalize(config: Any = None) -> dict[str, int]:
    """Return all defaults; reject unknown fields, booleans and nonfinite/nonintegers."""
    if config is None:
        config = {}
    if not isinstance(config, dict):
        raise ValueError("filter config 必须是对象")
    if any(key not in _LIMITS for key in config):
        raise ValueError("未知的 filter config 字段")
    result = {}
    for name, maximum in _LIMITS.items():
        value = config.get(name, 0)
        if (type(value) not in (int, float) or not 0 <= value <= maximum
                or not math.isfinite(value) or int(value) != value):
            raise ValueError(f"{name} 必须是 0..{maximum} 的整数")
        result[name] = int(value)
    return result


def _tiles(shape: tuple[int, int]):
    height, width = shape
    for top in range(0, height, TILE_SIDE):
        for left in range(0, width, TILE_SIDE):
            yield top, left, min(height, top + TILE_SIDE), min(width, left + TILE_SIDE)


def _local(mask: np.ndarray, locks: np.ndarray, coverage: np.ndarray, radius: int, kind: str) -> None:
    """Read a stage snapshot with halos; publish only known covered unlocked pixels.

    Each primitive is a stage, so opening/closing reimpose protected states even
    between erosion and dilation. No in-place tile feedback or seam artifacts.
    """
    output = mask.copy()
    height, width = mask.shape
    kernel = np.ones((2 * radius + 1, 2 * radius + 1), np.uint8)
    for top, left, bottom, right in _tiles(mask.shape):
        y, x = max(0, top - radius), max(0, left - radius)
        end_y, end_x = min(height, bottom + radius), min(width, right + radius)
        halo = np.s_[y:end_y, x:end_x]
        binary = ((mask[halo] == 2) & coverage[halo]).astype(np.uint8)
        if kind == "median":
            filtered = cv2.medianBlur(binary, 2 * radius + 1)
        else:
            function = cv2.erode if kind == "erode" else cv2.dilate
            filtered = function(binary, kernel, borderType=cv2.BORDER_CONSTANT, borderValue=0)
        roi = np.s_[top:bottom, left:right]
        writable = coverage[roi] & (mask[roi] != 0) & ~locks[roi]
        values = filtered[top-y:bottom-y, left-x:right-x] + 1
        np.copyto(output[roi], values, where=writable)
    mask[:] = output


def _components(mask: np.ndarray, locks: np.ndarray, coverage: np.ndarray,
                state: int, area: int, holes: bool = False) -> None:
    """Global connectivity, bounded by the existing native map size limit.

    Keep one int32 label raster, not per-component bounding boxes/coordinate
    lists. Counting and adjacency checks use bounded tiles (including for maps
    with millions of tiny islands); OpenCV stats tables are deliberately avoided.
    """
    binary = np.empty(mask.shape, np.uint8)
    for top, left, bottom, right in _tiles(mask.shape):
        roi = np.s_[top:bottom, left:right]
        binary[roi] = (mask[roi] == state) & coverage[roi]
    count, labels = cv2.connectedComponents(binary, connectivity=4 if state == 2 else 8, ltype=cv2.CV_32S)
    del binary
    sizes = np.zeros(count, np.uint32)
    forbidden = np.zeros(count, bool) if holes else None
    height, width = mask.shape
    for top, left, bottom, right in _tiles(mask.shape):
        roi = np.s_[top:bottom, left:right]
        ids, counts = np.unique(labels[roi], return_counts=True)
        sizes[ids] += counts.astype(np.uint32)
        if forbidden is not None:
            y, x = max(0, top-1), max(0, left-1)
            halo = np.s_[y:min(height, bottom+1), x:min(width, right+1)]
            unknown = ((mask[halo] == 0) | ~coverage[halo]).astype(np.uint8)
            adjacent = cv2.dilate(unknown, np.ones((3, 3), np.uint8))
            adjacent = adjacent[top-y:bottom-y, left-x:right-x].astype(bool)
            forbidden[labels[roi][adjacent]] = True
    selected = sizes <= area if holes else sizes < area
    selected[0] = False
    if forbidden is not None:
        forbidden[labels[0, :]] = True
        forbidden[labels[-1, :]] = True
        forbidden[labels[:, 0]] = True
        forbidden[labels[:, -1]] = True
        selected &= ~forbidden
    for top, left, bottom, right in _tiles(mask.shape):
        roi = np.s_[top:bottom, left:right]
        writable = selected[labels[roi]] & coverage[roi] & ~locks[roi] & (mask[roi] != 0)
        mask[roi][writable] = 1 if state == 2 else 2


def apply(mask: np.ndarray, locks: np.ndarray, coverage: np.ndarray, config: Any = None,
          *, region: tuple[int, int, int, int] | None = None) -> None:
    """Filter full-map context, publishing only the optional validated rectangle.

    Region coordinates are validated by the operation rectangle helper. All
    stages run on a full snapshot so morphology and connectivity across the
    selection boundary remain identical to a whole-map filter. Manual locks,
    unknown states and uncovered pixels remain protected at every stage.
    """
    settings = normalize(config)
    if mask.ndim != 2 or locks.shape != mask.shape or coverage.shape != mask.shape:
        raise ValueError("filter 遮罩尺寸不一致")
    if (not mask.size or mask.size > MAX_PIXELS or max(mask.shape) > MAX_SIDE):
        raise ValueError("filter 遮罩超过地图尺寸限制")
    output = mask
    if region is not None:
        mask = mask.copy()
    for name, kinds in (("medianRadius", ("median",)),
                        ("openRadius", ("erode", "dilate")),
                        ("closeRadius", ("dilate", "erode"))):
        if radius := settings[name]:
            for kind in kinds:
                _local(mask, locks, coverage, radius, kind)
    for name, state, holes in (("minWalkableArea", 2, False),
                               ("minBlockedArea", 1, False),
                               ("fillHoleArea", 1, True)):
        if area := settings[name]:
            _components(mask, locks, coverage, state, area, holes)
    if radius := settings["erodeRadius"]:
        _local(mask, locks, coverage, radius, "erode")
    if region is not None:
        x, y, width, height = region
        roi = np.s_[y:y+height, x:x+width]
        output[roi] = mask[roi]
