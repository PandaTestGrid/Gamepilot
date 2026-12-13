"""Grid shortest-path search and polyline smoothing of the forward route planner."""
from __future__ import annotations

import heapq
import itertools
import math
from dataclasses import dataclass

import numpy as np

from .forward_route_types import (
    REASON_SEARCH_NO_PATH,
    REASON_SEARCH_OK,
    REASON_START_GOAL_BLOCKED,
    Point,
    PreparedGrid,
    RouteResult,
    fail,
)

SMOOTH_SPACING = 0.04
_NEIGHBOURS = tuple((dx, dy) for dy in (-1, 0, 1) for dx in (-1, 0, 1) if dx or dy)


def cell_of(grid: PreparedGrid, point: Point) -> tuple[int, int]:
    """Grid cell ``(x, y)`` containing a normalized point (clamped to the grid)."""
    return (
        min(grid.width - 1, math.floor(point[0] * grid.width)),
        min(grid.height - 1, math.floor(point[1] * grid.height)),
    )


def cell_center(grid: PreparedGrid, x: int, y: int) -> Point:
    """Normalized centre of a grid cell."""
    return ((x + 0.5) / grid.width, (y + 0.5) / grid.height)


@dataclass(frozen=True)
class PathTree:
    """Result of one Dijkstra run from ``start``: cost and parent per cell (padded flat indices)."""

    grid: PreparedGrid
    start: tuple[int, int]
    cost: list[float]
    parent: list[int]

    def _flat(self, cell: tuple[int, int]) -> int:
        return (cell[1] + 1) * (self.grid.width + 2) + cell[0] + 1

    def reaches(self, cell: tuple[int, int]) -> bool:
        """True when the cell is connected to the start through safe cells."""
        return self.cost[self._flat(cell)] < math.inf

    def path(self, cell: tuple[int, int]) -> list[tuple[int, int]]:
        """Cells from the start to ``cell`` (inclusive); ``cell`` must be reachable."""
        stride = self.grid.width + 2
        begin, current = self._flat(self.start), self._flat(cell)
        flat = [current]
        while current != begin:
            current = self.parent[current]
            flat.append(current)
        flat.reverse()
        return [(i % stride - 1, i // stride - 1) for i in flat]


def shortest_path_tree(grid: PreparedGrid, start: tuple[int, int]) -> PathTree:
    """One Dijkstra over the whole safe grid (8-connected, diagonal moves need both side cells safe).

    Step cost is ``hypot(dx*sx, dy*sy) * (cost[a] + cost[b]) / 2``, so optimal costs equal the per-goal A*
    of the TypeScript planner; equal-cost paths may be tie-broken differently.
    """
    stride = grid.width + 2
    padded_safe = np.zeros((grid.height + 2, stride), dtype=bool)
    padded_safe[1:-1, 1:-1] = grid.safe
    padded_cost = np.ones((grid.height + 2, stride))
    padded_cost[1:-1, 1:-1] = grid.costs
    safe, cost = padded_safe.ravel().tolist(), padded_cost.ravel().tolist()
    moves = [(dy * stride + dx, math.hypot(dx * grid.sx, dy * grid.sy), dx, dy * stride, dx != 0 and dy != 0)
             for dx, dy in _NEIGHBOURS]
    distance = [math.inf] * len(safe)
    parent = [-1] * len(safe)
    first = (start[1] + 1) * stride + start[0] + 1
    distance[first] = 0.0
    heap: list[tuple[float, int]] = [(0.0, first)]
    pop, push = heapq.heappop, heapq.heappush
    while heap:
        spent, i = pop(heap)
        if spent != distance[i]:
            continue
        here = cost[i]
        for offset, length, side_x, side_y, diagonal in moves:
            j = i + offset
            if not safe[j] or (diagonal and (not safe[i + side_x] or not safe[i + side_y])):
                continue
            total = spent + length * (here + cost[j]) / 2
            if total >= distance[j]:
                continue
            distance[j] = total
            parent[j] = i
            push(heap, (total, j))
    return PathTree(grid, start, distance, parent)


def route_from_tree(tree: PathTree, start: Point, goal: Point) -> RouteResult:
    """Route from the tree's start point to ``goal`` (``blocked`` / ``no_path`` / ``ok`` like the TS search).

    ``start`` must be the point whose cell is ``tree.start``. Points are the exact start, the centre of
    every cell on the path, and the exact goal, with repeated points removed.
    """
    grid = tree.grid
    goal_cell = cell_of(grid, goal)
    if not grid.safe[tree.start[1], tree.start[0]] or not grid.safe[goal_cell[1], goal_cell[0]]:
        return fail("blocked", REASON_START_GOAL_BLOCKED)
    if not tree.reaches(goal_cell):
        return fail("no_path", REASON_SEARCH_NO_PATH)
    raw = [start, *(cell_center(grid, x, y) for x, y in tree.path(goal_cell)), goal]
    points = [p for n, p in enumerate(raw) if not n or p != raw[n - 1]]
    return RouteResult("ok", REASON_SEARCH_OK, points)


def _clear(grid: PreparedGrid, a: Point, b: Point) -> bool:
    """Line of sight between two points over the safe grid (4 samples per cell)."""
    cells = max(abs(b[0] - a[0]) * grid.width, abs(b[1] - a[1]) * grid.height)
    steps = max(1, math.ceil(cells * 4))
    t = np.arange(steps + 1) / steps
    x = np.clip(np.floor((a[0] + (b[0] - a[0]) * t) * grid.width), 0, grid.width - 1).astype(np.intp)
    y = np.clip(np.floor((a[1] + (b[1] - a[1]) * t) * grid.height), 0, grid.height - 1).astype(np.intp)
    return bool(grid.safe[y, x].all())


def smooth_route(grid: PreparedGrid, points: list[Point]) -> list[Point]:
    """Straighten a grid path by line of sight over the same safe grid, then resample it every <= 0.04.

    The result only bends at real obstacle corners and keeps both endpoints exactly. Paths with fewer
    than three points are returned as a copy.
    """
    if len(points) < 3:
        return [(p[0], p[1]) for p in points]
    kept = [points[0]]
    anchor = 0
    while anchor < len(points) - 1:
        nxt = len(points) - 1
        while nxt > anchor + 1 and not _clear(grid, points[anchor], points[nxt]):
            nxt -= 1
        kept.append(points[nxt])
        anchor = nxt
    out = [kept[0]]
    for a, b in itertools.pairwise(kept):
        pieces = max(1, math.ceil(math.hypot(b[0] - a[0], b[1] - a[1]) / SMOOTH_SPACING))
        out.extend((a[0] + (b[0] - a[0]) * p / pieces, a[1] + (b[1] - a[1]) * p / pieces) for p in range(1, pieces + 1))
    return out
