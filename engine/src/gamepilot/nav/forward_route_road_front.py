"""Road-front goal selection: anchored start, frontmost reachable road point nearest the screen centre."""
from __future__ import annotations

import math
from collections.abc import Mapping, Sequence
from typing import Any

import numpy as np

from .forward_route_palette import keys_match, literal_ground_keys, pixel_codes
from .forward_route_search import cell_of, route_from_tree, shortest_path_tree, smooth_route
from .forward_route_types import (
    REASON_INVALID_ENDPOINTS,
    REASON_NO_FRONT,
    REASON_NO_START,
    Point,
    PreparedGrid,
    RouteConfig,
    RouteResult,
    fail,
)
from .forward_route_validate import unit_point

ROW_STEP = 0.035
# A farther row must beat the remembered one by this much before the goal moves.
GOAL_HYSTERESIS = ROW_STEP * 2
_COLUMNS = (5, 75)
_RUN_MIN = 0.04


class _Ground:
    """Pixel-level ground lookup (class colour match, opaque, outside manual exclusions)."""

    def __init__(self, rgba: np.ndarray, classes: Sequence[Mapping[str, Any]], config: RouteConfig) -> None:
        self.height, self.width = rgba.shape[:2]
        self.pixels = keys_match(pixel_codes(rgba), literal_ground_keys(classes, config.ground_classes, trim=False))
        self.exclusions = config.exclusions
        self.self_mask = config.self_mask

    def __call__(self, x: float, y: float) -> bool:
        px, py = min(self.width - 1, math.floor(x * self.width)), min(self.height - 1, math.floor(y * self.height))
        if px < 0 or py < 0 or not self.pixels[py, px]:
            return False
        return not any(lo <= x <= hi and top <= y <= bottom for lo, top, hi, bottom in self.exclusions)

    def in_self_mask(self, x: float, y: float) -> bool:
        m = self.self_mask
        return m is not None and m[0] <= x <= m[2] and m[1] <= y <= m[3]


def _find_start(ground: _Ground, grid: PreparedGrid, anchor: Point) -> Point | None:
    """Narrow patch right in front of the feet that the safe grid accepts as a start."""
    y = min(0.96, anchor[1])
    while y >= max(0.0, anchor[1] - 0.1):
        for dx in (0, -0.015, 0.015, -0.03, 0.03):
            x = anchor[0] + dx
            if 0 < x < 1 and (ground(x, y) or ground.in_self_mask(x, y)):
                cx, cy = cell_of(grid, (x, y))
                if grid.safe[cy, cx]:
                    return (x, y)
        y -= 0.015
    return None


def _candidates(ground: _Ground, y: float, target_x: float) -> list[Point]:
    """Per connected road run on row ``y``, the point nearest ``target_x``, pulled in from the run edges."""
    runs: list[tuple[float, float]] = []
    left: float | None = None
    for col in range(_COLUMNS[0], _COLUMNS[1] + 1):
        x = col / 80
        safe = col < _COLUMNS[1] and ground(x, y)
        if safe and left is None:
            left = x
        if not safe and left is not None:
            if x - left >= _RUN_MIN:
                runs.append((left, x - 1 / 80))
            left = None
    points = []
    for lo, hi in runs:
        margin = min(0.02, (hi - lo) / 2)
        points.append((min(hi - margin, max(lo + margin, target_x)), y))
    points.sort(key=lambda p: abs(p[0] - target_x))
    return points[:2]


def _grid_candidates(grid: PreparedGrid, y: float, target_x: float) -> list[Point]:
    """Like `_candidates`, but from the cells the search can actually reach, not from raw ground pixels.

    The pixel candidates are pulled in a fixed 0.02 from the run edge, which matches the default
    clearance. With a wider berth (a close obstacle) that point lands on an unwalkable cell and every
    row is "unreachable" although a corridor is right there.
    """
    row = min(grid.height - 1, max(0, math.floor(y * grid.height)))
    first, last = math.ceil(_COLUMNS[0] / 80 * grid.width), math.floor(_COLUMNS[1] / 80 * grid.width) - 1
    runs: list[tuple[int, int]] = []
    start: int | None = None
    for col in range(first, last + 2):
        walkable = col <= last and bool(grid.safe[row, col])
        if walkable and start is None:
            start = col
        if not walkable and start is not None:
            if (col - start) / grid.width >= _RUN_MIN:
                runs.append((start, col - 1))
            start = None
    points = [(min(hi + 0.5, max(lo + 0.5, target_x * grid.width)) / grid.width, y) for lo, hi in runs]
    points.sort(key=lambda p: abs(p[0] - target_x))
    return points[:2]


def plan_on_grid(rgba: np.ndarray, classes: Sequence[Mapping[str, Any]], grid: PreparedGrid, anchor: Point,
                 config: RouteConfig, target_x: float = 0.5, previous_goal: Point | None = None) -> RouteResult:
    """Plan the forward route on an already prepared grid (must be ``prepare_grid`` of the same inputs)."""
    ground = _Ground(rgba, classes, config)
    origin = _find_start(ground, grid, anchor)
    if origin is None:
        return fail("blocked", REASON_NO_START)
    tree = shortest_path_tree(grid, cell_of(grid, origin))

    def reach(goal: Point) -> RouteResult:
        if not unit_point(goal):
            return fail("invalid", REASON_INVALID_ENDPOINTS)
        route = route_from_tree(tree, origin, goal)
        if route.status != "ok":
            return route
        route.points = smooth_route(grid, route.points)
        route.goal = (goal[0], goal[1])
        return route

    best: RouteResult | None = None
    # Raw-ground candidates first (what the browser planner does); only when none of them is reachable,
    # candidates from the walkable cells. Identical results wherever the first pass already succeeds.
    for candidates in (lambda row: _candidates(ground, row, target_x), lambda row: _grid_candidates(grid, row, target_x)):
        y = 0.12
        while y < origin[1] - 0.12 and best is None:
            for goal in candidates(y):
                route = reach(goal)
                if route.status == "ok":
                    best = route
                    break
            y += ROW_STEP
        if best is not None:
            break
    if best is None or best.goal is None:
        return fail("no_path", REASON_NO_FRONT)
    # Hysteresis: the nearest reachable row flips frame to frame near a boundary.
    if (previous_goal is not None and previous_goal[1] < origin[1] - 0.12
            and best.goal[1] > previous_goal[1] - GOAL_HYSTERESIS and ground(*previous_goal)):
        kept = reach(previous_goal)
        if kept.status == "ok":
            return kept
    return best
