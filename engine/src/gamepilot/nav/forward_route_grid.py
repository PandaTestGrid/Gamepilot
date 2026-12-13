"""Safety / cost grid of the forward route planner (numpy block reductions per grid cell)."""
from __future__ import annotations

import math
from collections.abc import Mapping, Sequence
from typing import Any

import numpy as np

from .forward_route_inflate import inflate
from .forward_route_palette import build_palette, keys_match, pixel_codes
from .forward_route_types import (
    REASON_INVALID_CONFIG,
    PreparedGrid,
    Rect,
    RouteConfig,
    RouteResult,
    fail,
)
from .forward_route_validate import check_buffers, check_config

# Extra distance kept from a near obstacle, as a fraction of the mask width, on top of `clearance`.
NEAR_CLEARANCE = 0.04
HARD_DEPTH_JUMP = 0.3
RESTORE_DEPTH_TOLERANCE = 0.12
MAX_GRID = 160


def js_round(value: float) -> int:
    """``Math.round``: halves go up."""
    return math.floor(value + 0.5)


def cell_ranges(cells: int, size: int) -> tuple[np.ndarray, np.ndarray]:
    """Source index range ``[lo, hi)`` read by every one of ``cells`` grid cells over ``size`` samples
    (floor/ceil rule, so fractionally overlapping cells share their boundary samples)."""
    index = np.arange(cells)
    lo = np.floor((index / cells) * size).astype(np.int64)
    hi = np.ceil(((index + 1) / cells) * size).astype(np.int64)
    return np.clip(lo, 0, size), np.clip(hi, 0, size)


def cell_reduce(ufunc: np.ufunc, values: np.ndarray, identity: float, ys: tuple[np.ndarray, np.ndarray],
                xs: tuple[np.ndarray, np.ndarray]) -> np.ndarray:
    """``ufunc`` reduction of ``values[y0:y1, x0:x1]`` for each cell; ranges may overlap. Uses one
    ``reduceat`` per axis over interleaved (start, end) indices and keeps every even result."""
    height = values.shape[0]
    padded = np.concatenate([values, np.full((height, 1), identity, dtype=values.dtype)], axis=1)
    index = np.empty(xs[0].size * 2, dtype=np.intp)
    index[0::2], index[1::2] = xs
    columns = ufunc.reduceat(padded, index, axis=1)[:, 0::2]
    padded = np.concatenate([columns, np.full((1, columns.shape[1]), identity, dtype=values.dtype)], axis=0)
    index = np.empty(ys[0].size * 2, dtype=np.intp)
    index[0::2], index[1::2] = ys
    return ufunc.reduceat(padded, index, axis=0)[0::2]


def _berth(obstacle: np.ndarray, sx: float, sy: float, radius: float) -> np.ndarray:
    """Cells within `radius` source pixels of an obstacle cell.

    `inflate` also marks the outermost ring unsafe; padding keeps that ring outside the grid, so
    the screen edge and the feet row are not blocked by a berth that has nothing to do with them.
    """
    if not obstacle.any():
        return np.zeros_like(obstacle)
    px, py = math.ceil(radius / sx) + 1, math.ceil(radius / sy) + 1
    padded = np.pad(obstacle, ((py, py), (px, px)))
    return ~inflate(padded, sx, sy, radius)[py:-py, px:-px]


def _intersects(left: np.ndarray, right: np.ndarray, top: np.ndarray, bottom: np.ndarray, rect: Rect) -> np.ndarray:
    return (top[:, None] < rect[3]) & (bottom[:, None] > rect[1]) & (left[None, :] < rect[2]) & (right[None, :] > rect[0])


def _person_in_mask(codes: np.ndarray, person_keys: frozenset[int], mask: Rect) -> bool:
    mh, mw = codes.shape
    ml, mr = max(0, math.floor(mask[0] * mw)), min(mw, math.ceil(mask[2] * mw))
    mt, mb = max(0, math.floor(mask[1] * mh)), min(mh, math.ceil(mask[3] * mh))
    if not person_keys or mt >= mb or ml >= mr:
        return False
    return bool(keys_match(codes[mt:mb, ml:mr], person_keys).any())


def _ellipse(left: np.ndarray, right: np.ndarray, top: np.ndarray, bottom: np.ndarray, mask: Rect) -> np.ndarray:
    rx, ry = (mask[2] - mask[0]) / 2, (mask[3] - mask[1]) / 2
    if rx <= 0 or ry <= 0:
        return np.zeros((top.size, left.size), dtype=bool)
    dx = (((left + right) / 2) - (mask[0] + rx)) / rx
    dy = (((top + bottom) / 2) - (mask[1] + ry)) / ry
    return (dy * dy)[:, None] + (dx * dx)[None, :] <= 1


def _restore_occluded(unsafe: np.ndarray, costs: np.ndarray, means: np.ndarray, mask: Rect,
                      exclusions: Sequence[Rect]) -> None:
    """Re-open ground cells hidden by the character when both sides of the mask show matching-depth ground."""
    gh, gw = unsafe.shape
    ml = max(0, math.floor(mask[0] * gw))
    mr = min(gw - 1, math.ceil(mask[2] * gw) - 1)
    mt = max(0, math.floor(mask[1] * gh))
    mb = min(gh - 1, math.ceil(mask[3] * gh) - 1)
    margin = max(2, math.ceil(gw * 0.04))
    low, high = max(0, ml - margin), min(gw - 1, mr + margin)
    for y in range(mt, mb + 1):
        row = unsafe[y].tolist()
        sl, sr = ml - 1, mr + 1
        while sl >= low and row[sl]:
            sl -= 1
        while sr <= high and row[sr]:
            sr += 1
        if sl < low or sr > high:
            continue
        if abs(means[y, sl] - means[y, sr]) > RESTORE_DEPTH_TOLERANCE:
            continue
        for x in range(sl + 1, sr):
            left, right, top, bottom = x / gw, (x + 1) / gw, y / gh, (y + 1) / gh
            if any(left < r[2] and right > r[0] and top < r[3] and bottom > r[1] for r in exclusions):
                continue
            unsafe[y, x] = False
            costs[y, x] = 1.0


def _depth_statistics(depth: np.ndarray, gw: int, gh: int) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """Per-cell (bad, mean, cost, spread-unsafe) from the depth map; invalid samples never enter min/max/mean."""
    dh, dw = depth.shape
    values = depth.astype(np.float64)
    with np.errstate(invalid="ignore"):
        valid = np.isfinite(values) & (values >= 0) & (values <= 1)
    xs, ys = cell_ranges(gw, dw), cell_ranges(gh, dh)
    low = cell_reduce(np.minimum, np.where(valid, values, np.inf), np.inf, ys, xs)
    high = cell_reduce(np.maximum, np.where(valid, values, -np.inf), -np.inf, ys, xs)
    total = cell_reduce(np.add, np.where(valid, values, 0.0), 0.0, ys, xs)
    count = cell_reduce(np.add, valid.astype(np.int64), 0, ys, xs)
    area = (ys[1] - ys[0])[:, None] * (xs[1] - xs[0])[None, :]
    has = count > 0
    means = np.where(has, total / np.maximum(count, 1), 0.0)
    with np.errstate(invalid="ignore"):
        spread = np.where(has, high - low, -np.inf)
    bad = (count != area) | ~has | (spread >= HARD_DEPTH_JUMP)
    costs = 1 + np.maximum(0.0, spread) * 8
    return bad, means, costs, spread


def _depth_jumps(unsafe: np.ndarray, costs: np.ndarray, means: np.ndarray) -> None:
    """Hard depth discontinuities poison both cells; softer ones only raise the local cost."""
    pairs = (
        (np.s_[:, :-1], np.s_[:, 1:]),
        (np.s_[:-1, :], np.s_[1:, :]),
        (np.s_[:-1, :-1], np.s_[1:, 1:]),
        (np.s_[:-1, 1:], np.s_[1:, :-1]),
    )
    for a, b in pairs:
        jump = np.abs(means[a] - means[b])
        hard = jump >= HARD_DEPTH_JUMP
        unsafe[a] |= hard
        unsafe[b] |= hard
        soft = np.where(hard, 1.0, 1 + jump * 8)
        costs[a] = np.maximum(costs[a], soft)
        costs[b] = np.maximum(costs[b], soft)


def prepare_grid(rgba: np.ndarray, classes: Sequence[Mapping[str, Any]], depth: np.ndarray,
                 config: RouteConfig) -> PreparedGrid | RouteResult:
    """Build the clearance-inflated safe grid and cell costs shared by search and visualization.

    Every source pixel / depth sample overlapping a grid cell (floor/ceil rule) is read once: a cell is
    unsafe when any pixel is unknown or not safe ground, any depth sample is invalid, the depth spread is
    >= 0.3, a manual exclusion intersects it or (without person pixels in the self mask) it lies in the
    self-mask ellipse. Returns an ``invalid`` :class:`RouteResult` for bad buffers or configuration.
    """
    bad_buffers = check_buffers(rgba, depth, classes)
    if bad_buffers:
        return fail("invalid", bad_buffers)
    if check_config(config):
        return fail("invalid", REASON_INVALID_CONFIG)
    mh, mw = rgba.shape[:2]
    palette = build_palette(classes, config.ground_classes, config.blocked_classes)
    gw = min(mw, MAX_GRID, max(1, js_round(config.grid_width)))
    gh = min(mh, MAX_GRID, max(1, js_round(gw * mh / mw)))
    sx, sy = mw / gw, mh / gh
    cells = np.arange(gw), np.arange(gh)
    left, right = cells[0] / gw, (cells[0] + 1) / gw
    top, bottom = cells[1] / gh, (cells[1] + 1) / gh
    codes = pixel_codes(rgba)
    hazard = (~keys_match(codes, palette.safe_keys)).view(np.uint8)
    unsafe = cell_reduce(np.maximum, hazard, 0, cell_ranges(gh, mh), cell_ranges(gw, mw)).astype(bool)
    not_ground = unsafe.copy()  # cells with any unknown / non-walkable pixel, before depth and masks add theirs
    bad, means, costs, _ = _depth_statistics(depth, gw, gh)
    unsafe |= bad
    for rect in config.exclusions:
        unsafe |= _intersects(left, right, top, bottom, rect)
    mask = config.self_mask
    if mask is not None and not _person_in_mask(codes, palette.person_keys, mask):
        unsafe |= _ellipse(left, right, top, bottom, mask)
    _depth_jumps(unsafe, costs, means)
    if mask is not None:
        _restore_occluded(unsafe, costs, means, mask, config.exclusions)
    if config.near is not None:
        # Depth is relative, so the floor right in front of the camera always reads "near": ground is
        # never an obstacle for being close. Something close that is NOT ground is, and the route
        # keeps extra distance from it. Applied after the restore so it is never re-opened.
        nh, nw = config.near.shape
        near = np.ascontiguousarray(config.near).view(np.uint8)
        obstacle = cell_reduce(np.maximum, near, 0, cell_ranges(gh, nh), cell_ranges(gw, nw)).astype(bool) & not_ground
        unsafe |= _berth(obstacle, sx, sy, NEAR_CLEARANCE * mw)
    return PreparedGrid(gw, gh, sx, sy, inflate(unsafe, sx, sy, config.clearance * mw), costs)
