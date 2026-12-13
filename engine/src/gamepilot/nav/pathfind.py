"""A* 路径规划：在地图可走性栅格上求相邻路点之间的路线。

- 栅格：`walkable[y, x]` 为 True 表示可走；地图像素一格对应一格（不降采样）。
- 8 邻域；斜向移动要求两侧正交格都可走（不穿墙角），代价 √2。
- 启发函数：八方向（octile）距离，保证最优性。
- 起点/终点落在墙上时，搜索前在半径 `snap_radius` 内找最近的可走格；找不到就报错。
- 搜索节点数上限 `max_expansions`，超出视为无路（防止大图卡死）。

纯算法，不碰图片与 RPC；`plan_route` 负责把多个路点串成一整条路线。
"""

from __future__ import annotations

import heapq
import itertools
import math
from collections.abc import Sequence
from dataclasses import dataclass

import numpy as np

#: 默认吸附半径（像素）：起终点在墙里时，向外找最近可走格的最大距离
DEFAULT_SNAP_RADIUS = 12
#: 单段搜索的最大展开节点数
DEFAULT_MAX_EXPANSIONS = 400_000

_SQRT2 = math.sqrt(2.0)
_NEIGHBORS: tuple[tuple[int, int, float], ...] = (
    (1, 0, 1.0),
    (-1, 0, 1.0),
    (0, 1, 1.0),
    (0, -1, 1.0),
    (1, 1, _SQRT2),
    (1, -1, _SQRT2),
    (-1, 1, _SQRT2),
    (-1, -1, _SQRT2),
)


@dataclass(frozen=True)
class Cell:
    x: int
    y: int


class PathNotFoundError(ValueError):
    """两点之间没有可走路线（或点无法吸附到可走区域）。"""


#: 默认可走阈值：灰度 ≥ 该值视为可走（小地图/大地图里墙通常较暗）
DEFAULT_WALKABLE_THRESHOLD = 96


def walkable_mask(image_bgr: np.ndarray, threshold: int = DEFAULT_WALKABLE_THRESHOLD) -> np.ndarray:
    """BGR 地图 → 可走性布尔栅格：灰度 ≥ threshold 为可走。"""
    import cv2  # 局部导入：纯算法测试不需要 OpenCV 也能加载本模块

    gray = cv2.cvtColor(image_bgr, cv2.COLOR_BGR2GRAY) if image_bgr.ndim == 3 else image_bgr
    return np.asarray(gray >= threshold, dtype=bool)


def _octile(ax: int, ay: int, bx: int, by: int) -> float:
    dx = abs(ax - bx)
    dy = abs(ay - by)
    return (dx + dy) + (_SQRT2 - 2.0) * min(dx, dy)


def _snap(walkable: np.ndarray, point: Cell, radius: int) -> Cell:
    """点若在墙里，返回半径内最近的可走格；本身可走则原样返回。"""
    height, width = walkable.shape
    if not (0 <= point.x < width and 0 <= point.y < height):
        raise PathNotFoundError("路点超出地图范围")
    if walkable[point.y, point.x]:
        return point
    best: Cell | None = None
    best_distance = math.inf
    for dy in range(-radius, radius + 1):
        for dx in range(-radius, radius + 1):
            distance = math.hypot(dx, dy)
            if distance > radius or distance >= best_distance:
                continue
            x = point.x + dx
            y = point.y + dy
            if 0 <= x < width and 0 <= y < height and walkable[y, x]:
                best = Cell(x, y)
                best_distance = distance
    if best is None:
        raise PathNotFoundError("路点附近没有可走区域")
    return best


def astar(
    walkable: np.ndarray,
    start: Cell,
    goal: Cell,
    *,
    snap_radius: int = DEFAULT_SNAP_RADIUS,
    max_expansions: int = DEFAULT_MAX_EXPANSIONS,
) -> list[Cell]:
    """求从 start 到 goal 的最短路线（含两端）；起终点相同返回单点。"""
    if walkable.ndim != 2 or walkable.dtype != np.bool_:
        raise ValueError("walkable 必须是二维布尔数组")
    begin = _snap(walkable, start, snap_radius)
    end = _snap(walkable, goal, snap_radius)
    if begin == end:
        return [begin]

    height, width = walkable.shape
    open_heap: list[tuple[float, float, int, int]] = []
    best_cost: dict[tuple[int, int], float] = {(begin.x, begin.y): 0.0}
    parent: dict[tuple[int, int], tuple[int, int]] = {}
    heapq.heappush(open_heap, (_octile(begin.x, begin.y, end.x, end.y), 0.0, begin.x, begin.y))
    closed: set[tuple[int, int]] = set()
    expansions = 0

    while open_heap:
        _, cost, x, y = heapq.heappop(open_heap)
        if (x, y) in closed:
            continue
        if (x, y) == (end.x, end.y):
            return _reconstruct(parent, (x, y), (begin.x, begin.y))
        closed.add((x, y))
        expansions += 1
        if expansions > max_expansions:
            raise PathNotFoundError("路线过长，搜索超出上限")
        for dx, dy, step in _NEIGHBORS:
            nx = x + dx
            ny = y + dy
            if not (0 <= nx < width and 0 <= ny < height):
                continue
            if not walkable[ny, nx] or (nx, ny) in closed:
                continue
            # 斜向移动：两侧正交格都要可走，不能擦墙角穿过去
            if dx != 0 and dy != 0 and not (walkable[y, nx] and walkable[ny, x]):
                continue
            next_cost = cost + step
            key = (nx, ny)
            if next_cost < best_cost.get(key, math.inf):
                best_cost[key] = next_cost
                parent[key] = (x, y)
                heapq.heappush(open_heap, (next_cost + _octile(nx, ny, end.x, end.y), next_cost, nx, ny))
    raise PathNotFoundError("两点之间没有可走路线")


def _reconstruct(parent: dict[tuple[int, int], tuple[int, int]], node: tuple[int, int], root: tuple[int, int]) -> list[Cell]:
    path = [Cell(node[0], node[1])]
    while node != root:
        node = parent[node]
        path.append(Cell(node[0], node[1]))
    path.reverse()
    return path


def plan_route(
    walkable: np.ndarray,
    waypoints: Sequence[Cell],
    *,
    snap_radius: int = DEFAULT_SNAP_RADIUS,
    max_expansions: int = DEFAULT_MAX_EXPANSIONS,
) -> list[Cell]:
    """依次串联多个路点：相邻两段各自 A*，去掉段间重复的端点。少于 2 个路点直接报错。"""
    if len(waypoints) < 2:
        raise ValueError("至少需要 2 个路点才能规划路线")
    route: list[Cell] = []
    for start, goal in itertools.pairwise(waypoints):
        segment = astar(walkable, start, goal, snap_radius=snap_radius, max_expansions=max_expansions)
        route.extend(segment if not route else segment[1:])
    return route


__all__ = ["Cell", "PathNotFoundError", "astar", "plan_route"]
