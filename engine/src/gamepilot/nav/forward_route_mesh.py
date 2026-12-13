"""Perspective ground mesh (display only; never used by the search).

Port of `depth-ground-grid.ts` and `self-occlusion-ground.ts`. Relative inverse-depth pinhole
proxy, NOT calibrated geometry or metres: constant lateral / depth coordinates are intersected with
the observed safe-ground triangles. No horizon is inferred and nothing is drawn across unknown or
blocked cells. Segments are image-normalized (x, y) pairs, vectorized with numpy.
"""
from __future__ import annotations

import math
from collections.abc import Sequence

import numpy as np

from .forward_route_types import Rect

DEPTH_BIAS = 0.08          # z = 1 / (depth + bias)
MAX_TRIANGLE_RATIO = 1.7   # a triangle spanning more depth than this is a jump, not a surface
DEPTH_LEVELS = 12          # depth contours between the 5th and 95th percentile of z
LATERAL_LEVELS = 12        # lateral contours on each side of the principal point
MIN_SPREAD = 0.08          # flat depth cannot support a perspective reconstruction
EMPTY = np.empty((0, 4), dtype=np.float64)


def _sample(depth: np.ndarray, width: int, height: int) -> np.ndarray:
    """Depth at every cell centre (`floor` rule of the browser planner), as float64."""
    dh, dw = depth.shape
    rows = np.minimum(dh - 1, np.floor(((np.arange(height) + 0.5) / height) * dh).astype(np.int64))
    cols = np.minimum(dw - 1, np.floor(((np.arange(width) + 0.5) / width) * dw).astype(np.int64))
    return depth[np.ix_(rows, cols)].astype(np.float64)


def _contours(values: np.ndarray, xs: np.ndarray, ys: np.ndarray, levels: np.ndarray) -> np.ndarray:
    """Segments where each triangle (rows of the three [M, 3] arrays) crosses a level of `values`."""
    crossing, hit_x, hit_y = [], [], []
    for edge in range(3):
        a, b = values[:, edge, None], values[:, (edge + 1) % 3, None]
        crossed = (a < levels[None, :]) != (b < levels[None, :])
        with np.errstate(divide="ignore", invalid="ignore"):
            t = np.where(crossed, (levels[None, :] - a) / (b - a), 0.0)
        xa, xb = xs[:, edge, None], xs[:, (edge + 1) % 3, None]
        ya, yb = ys[:, edge, None], ys[:, (edge + 1) % 3, None]
        crossing.append(crossed)
        hit_x.append(xa + t * (xb - xa))
        hit_y.append(ya + t * (yb - ya))
    crossed, hit_x, hit_y = np.stack(crossing), np.stack(hit_x), np.stack(hit_y)
    triangle, level = np.nonzero(crossed.sum(axis=0) == 2)
    if triangle.size == 0:
        return EMPTY
    first = crossed.argmax(axis=0)[triangle, level]
    second = 2 - crossed[::-1].argmax(axis=0)[triangle, level]
    return np.column_stack([hit_x[first, triangle, level], hit_y[first, triangle, level],
                            hit_x[second, triangle, level], hit_y[second, triangle, level]])


def ground_segments(safe: np.ndarray, depth: np.ndarray, only_touching: np.ndarray | None = None) -> np.ndarray:
    """Mesh segments [S, 4] (x0, y0, x1, y1) for a safe-cell grid [h, w] and a depth map [dh, dw]."""
    height, width = safe.shape
    if depth.ndim != 2 or depth.size < 1 or width < 2 or height < 2:
        return EMPTY
    d = _sample(depth, width, height)
    valid = np.isfinite(d) & (d >= 0) & (d <= 1)
    z = np.where(valid, 1.0 / (np.where(valid, d, 0.0) + DEPTH_BIAS), np.nan)
    observed = z[safe.astype(bool) & valid]
    if observed.size < 4:
        return EMPTY
    observed.sort()
    near, far = observed[math.floor(observed.size * 0.05)], observed[math.floor(observed.size * 0.95)]
    if far - near < MIN_SPREAD:
        return EMPTY
    step = (far - near) / DEPTH_LEVELS
    nx = np.broadcast_to((np.arange(width) + 0.5) / width, (height, width))
    ny = np.broadcast_to(((np.arange(height) + 0.5) / height)[:, None], (height, width))
    u = (nx - 0.5) * z
    index = np.arange(width * height).reshape(height, width)
    a, b, c, e = index[:-1, :-1].ravel(), index[:-1, 1:].ravel(), index[1:, :-1].ravel(), index[1:, 1:].ravel()
    triangles = np.concatenate([np.stack([a, b, e], axis=1), np.stack([a, e, c], axis=1)])
    flat_z, safe_flat, valid_flat = z.ravel(), safe.astype(bool).ravel(), valid.ravel()
    keep = safe_flat[triangles].all(axis=1) & valid_flat[triangles].all(axis=1)
    if only_touching is not None:
        keep &= np.asarray(only_touching, dtype=bool).ravel()[triangles].any(axis=1)
    triangles = triangles[keep]
    zs = flat_z[triangles]
    smooth = zs.max(axis=1) / zs.min(axis=1) <= MAX_TRIANGLE_RATIO
    triangles, zs = triangles[smooth], zs[smooth]
    if triangles.shape[0] == 0:
        return EMPTY
    xs, ys, us = nx.ravel()[triangles], ny.ravel()[triangles], u.ravel()[triangles]
    depth_levels = near + np.arange(1, DEPTH_LEVELS) * step
    lateral_levels = np.arange(-LATERAL_LEVELS, LATERAL_LEVELS + 1) * near * 0.09
    return np.concatenate([_contours(zs, xs, ys, depth_levels), _contours(us, xs, ys, lateral_levels)])


def occlusion_segments(safe: np.ndarray, depth: np.ndarray, mask: Rect, anchor: tuple[float, float],
                       exclusions: Sequence[Rect]) -> np.ndarray:
    """Mesh through the character: rows hidden by it are interpolated only where ground on both
    sides of the mask shows matching depth. Display only; manual exclusions always win."""
    height, width = safe.shape
    left, top, right, bottom = mask
    if anchor[0] < left - 0.05 or anchor[0] > right + 0.05 or anchor[1] < top or anchor[1] > bottom + 0.05:
        return EMPTY
    samples = _sample(depth, width, height)
    observed = safe.astype(bool)
    filled, inferred = observed.copy(), np.zeros_like(observed)
    low, high = math.ceil(left * width - 0.5) - 1, math.floor(right * width - 0.5) + 1
    if low < 1 or high >= width - 1 or high <= low or (high - low) / width > 0.3:
        return EMPTY
    margin = max(2, math.ceil(width * 0.04))
    finite = np.isfinite(samples) & (samples >= 0) & (samples <= 1)
    for y in range(height):
        ny = (y + 0.5) / height
        if ny < top or ny > min(bottom, anchor[1] + 0.03):
            continue

        def supported(x: int, row: int = y) -> bool:
            return 0 <= x < width and bool(observed[row, x]) and bool(finite[row, x])

        sl, sr = low, high
        while sl >= max(1, low - margin) and not (supported(sl) and supported(sl - 1)):
            sl -= 1
        while sr <= min(width - 2, high + margin) and not (supported(sr) and supported(sr + 1)):
            sr += 1
        if sl < max(1, low - margin) or sr > min(width - 2, high + margin):
            continue
        ends = samples[y, [sl - 1, sl, sr, sr + 1]]
        if ends.max() - ends.min() > 0.1:
            continue
        a, b = samples[y, sl], samples[y, sr]
        for x in range(sl + 1, sr):
            if any(x / width < er and (x + 1) / width > el and y / height < eb and (y + 1) / height > et
                   for el, et, er, eb in exclusions):
                continue
            filled[y, x] = inferred[y, x] = True
            samples[y, x] = a + (b - a) * (x - sl) / (sr - sl)
    return ground_segments(filled, samples, inferred)


def path(segments: np.ndarray) -> str:
    """SVG path of normalized segments; 3 decimals is well under a pixel on any preview."""
    return "".join(f"M{x0:.3f},{y0:.3f}L{x1:.3f},{y1:.3f}" for x0, y0, x1, y1 in segments)
