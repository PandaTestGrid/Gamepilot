"""Blocked-start fallback: a short connector from the feet, through the character mask, to confirmed ground."""
from __future__ import annotations

import math
from collections.abc import Mapping, Sequence
from dataclasses import replace
from typing import Any

import numpy as np

from .forward_route_grid import prepare_grid
from .forward_route_palette import build_palette, keys_match, pixel_codes
from .forward_route_road_front import plan_on_grid
from .forward_route_types import REASON_CONNECTOR, Point, PreparedGrid, Rect, RouteConfig, RouteResult
from .forward_route_validate import unit_point

MAX_CONNECTOR_DISTANCE = 0.25
EPSILON = 1e-10


def _span(a: Point, b: Point, rect: Rect) -> tuple[float, float] | None:
    """Closed segment/rectangle intersection as a parameter span, including thin rectangles and touches."""
    lo, hi = 0.0, 1.0
    for axis in (0, 1):
        delta = b[axis] - a[axis]
        if delta == 0:
            if a[axis] < rect[axis] or a[axis] > rect[axis + 2]:
                return None
        else:
            p, q = (rect[axis] - a[axis]) / delta, (rect[axis + 2] - a[axis]) / delta
            lo, hi = max(lo, min(p, q)), min(hi, max(p, q))
            if lo > hi:
                return None
    return lo, hi


def _spans(a: Point, b: Point, rects: tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Vectorized :func:`_span` over arrays of rectangles ``(left, top, right, bottom)``: (hit, lo, hi)."""
    shape = rects[0].shape
    lo, hi, hit = np.zeros(shape), np.ones(shape), np.ones(shape, dtype=bool)
    for axis in (0, 1):
        near, far = rects[axis], rects[axis + 2]
        delta = b[axis] - a[axis]
        if delta == 0:
            hit &= ~((a[axis] < near) | (a[axis] > far))
        else:
            p, q = (near - a[axis]) / delta, (far - a[axis]) / delta
            lo, hi = np.maximum(lo, np.minimum(p, q)), np.minimum(hi, np.maximum(p, q))
    return hit & (lo <= hi), lo, hi


def _cells_ok(accepted: np.ndarray, a: Point, b: Point, own: tuple[float, float] | None) -> bool:
    """Every cell/pixel the segment touches must be accepted, except those only inside the self mask."""
    height, width = accepted.shape
    left = max(0, math.floor(min(a[0], b[0]) * width) - 1)
    right = min(width - 1, math.floor(max(a[0], b[0]) * width))
    top = max(0, math.floor(min(a[1], b[1]) * height) - 1)
    bottom = min(height - 1, math.floor(max(a[1], b[1]) * height))
    if left > right or top > bottom:
        return True
    ys, xs = np.mgrid[top:bottom + 1, left:right + 1]
    hit, lo, hi = _spans(a, b, (xs / width, ys / height, (xs + 1) / width, (ys + 1) / height))
    if own is not None:
        hit &= (lo < own[0] - EPSILON) | (hi > own[1] + EPSILON)
    return not bool((hit & ~accepted[top:bottom + 1, left:right + 1]).any())


def _safe_segment(cells: np.ndarray, pixels: np.ndarray, a: Point, b: Point, manual: Sequence[Rect],
                  self_mask: Rect | None) -> bool:
    """Segment avoids manual exclusions and crosses only accepted grid cells and ground pixels; the part
    inside ``self_mask`` is exempt (self-occupancy hypothesis)."""
    if any(_span(a, b, rect) for rect in manual):
        return False
    own = _span(a, b, self_mask) if self_mask is not None else None
    return _cells_ok(cells, a, b, own) and _cells_ok(pixels, a, b, own)


def self_start_connector(rgba: np.ndarray, classes: Sequence[Mapping[str, Any]], depth: np.ndarray, anchor: Point,
                         config: RouteConfig, grid: PreparedGrid | None, self_mask: Rect | None,
                         manual_exclusions: Sequence[Rect]) -> RouteResult | None:
    """Blocked-start fallback only: connect the anchor to a nearby safe cell and continue from there.

    ``grid`` must be ``prepare_grid`` of the same inputs and ``config``; candidate routes are planned on it.
    Candidates are safe cells within ``min(0.25, mask half width + clearance + 0.04)`` of the anchor, from
    0.12 above to 0.04 below the feet, nearest first (above-the-feet rows before below). A candidate is
    accepted when the segment anchor->candidate is confirmed ground/depth (clearance 0 evidence grid and
    ground pixels, manual exclusions never) outside the self mask, and the road planner started from it
    succeeds with a first point that is itself reachable over the original safe grid with no waiver. The
    in-mask part is a self-occupancy hypothesis, never verified ground, and the safe grid is not modified.
    Returns ``None`` when the mask is disabled/invalid, the anchor is outside it, or no candidate works.
    """
    if (self_mask is None or grid is None or not unit_point(anchor) or not all(math.isfinite(v) and 0 <= v <= 1 for v in self_mask)
            or self_mask[0] >= self_mask[2] or self_mask[1] >= self_mask[3]
            or not self_mask[0] <= anchor[0] <= self_mask[2] or not self_mask[1] <= anchor[1] <= self_mask[3]):
        return None
    manual = tuple(manual_exclusions)
    palette = build_palette(classes, config.ground_classes, config.blocked_classes)
    pixels = keys_match(pixel_codes(rgba), palette.safe_keys)
    evidence = prepare_grid(rgba, classes, depth, replace(config, clearance=0.0, exclusions=manual))
    if isinstance(evidence, RouteResult):
        return None
    limit = min(MAX_CONNECTOR_DISTANCE, (self_mask[2] - self_mask[0]) / 2 + config.clearance + 0.04)
    ys, xs = np.nonzero(grid.safe)
    candidates: list[tuple[int, float, Point]] = []
    for y, x in zip(ys.tolist(), xs.tolist(), strict=True):
        point = ((x + 0.5) / grid.width, (y + 0.5) / grid.height)
        distance = math.hypot(point[0] - anchor[0], point[1] - anchor[1])
        if 0 < distance <= limit and anchor[1] - 0.12 <= point[1] <= anchor[1] + 0.04:
            candidates.append((0 if point[1] < anchor[1] else 1, distance, point))
    candidates.sort(key=lambda c: (c[0], c[1]))
    for _, _, point in candidates:
        if not _safe_segment(evidence.safe, pixels, anchor, point, manual, self_mask):
            continue
        route = plan_on_grid(rgba, classes, grid, point, config)
        if route.status != "ok" or not route.points or not _safe_segment(grid.safe, pixels, point, route.points[0], manual, None):
            continue
        connector = [(anchor[0], anchor[1]), (point[0], point[1])]
        merged = [*connector, *route.points]
        route.points = [p for i, p in enumerate(merged) if not i or p != merged[i - 1]]
        route.start_connector = connector
        route.reason = REASON_CONNECTOR
        return route
    return None
