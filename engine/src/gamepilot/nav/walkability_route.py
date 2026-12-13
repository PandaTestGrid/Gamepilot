"""Fail-closed routing and execution validation on saved native masks only."""
from __future__ import annotations

import itertools
import math
from typing import Any

import cv2
import numpy as np

from . import pathfind, walkability
from .walkability_ops import integer


def safe_mask(snapshot: walkability.Snapshot, margin: int = 0) -> np.ndarray:
    available = (snapshot.mask == 2).astype(np.uint8)
    if margin:
        available = cv2.erode(available, np.ones((margin*2+1, margin*2+1), np.uint8),
                              borderType=cv2.BORDER_CONSTANT, borderValue=0)
    return available.astype(bool)


def points(raw: Any, width: int, height: int, *, limit: int = 64) -> list[pathfind.Cell]:
    if not isinstance(raw, list) or not 2 <= len(raw) <= limit:
        raise ValueError(f"路线需要 2..{limit} 个点")
    result = []
    for point in raw:
        if isinstance(point, dict):
            x, y = point.get("x"), point.get("y")
        elif isinstance(point, (list, tuple)) and len(point) == 2:
            x, y = point
        else:
            raise ValueError("路点格式无效")
        result.append(pathfind.Cell(integer(x, "x", 0, width-1), integer(y, "y", 0, height-1)))
    return result


def segment(start: pathfind.Cell, end: pathfind.Cell) -> list[pathfind.Cell]:
    length = max(abs(end.x-start.x), abs(end.y-start.y))
    if length == 0:
        return [start]
    return [pathfind.Cell(round(start.x+(end.x-start.x)*i/length), round(start.y+(end.y-start.y)*i/length))
            for i in range(length+1)]


def validate(available: np.ndarray, route: list[pathfind.Cell]) -> None:
    budget = 0
    for begin, end in itertools.pairwise(route):
        budget += max(abs(end.x-begin.x), abs(end.y-begin.y))+1
        if budget > 1_000_000:
            raise ValueError("路线验证超出上限")
        previous = begin
        for point in segment(begin, end):
            if not available[point.y, point.x]:
                raise ValueError("路线经过未知或阻挡区域")
            if (point.x != previous.x and point.y != previous.y
                    and not (available[point.y, previous.x] and available[previous.y, point.x])):
                raise ValueError("路线穿过阻挡墙角")
            previous = point


def plan(map_id: str, params: dict[str, Any]) -> dict[str, Any]:
    snapshot = walkability.load(map_id, required=True)
    height, width = snapshot.mask.shape
    margin = integer(params.get("margin", 0), "margin", 0, 64)
    grid = integer(params.get("gridSize", 1), "gridSize", 1, 32)
    waypoints = points(params.get("waypoints"), width, height)
    available = safe_mask(snapshot, margin)
    if grid == 1:
        route = pathfind.plan_route(available, waypoints, snap_radius=0, max_expansions=100_000)
    else:
        # Every pixel in a coarse block must be walkable; never interpolate the
        # source/mask or let majority voting erase narrow walls/unknown holes.
        rows, cols = math.ceil(height/grid), math.ceil(width/grid)
        padded = np.zeros((rows*grid, cols*grid), bool)
        padded[:height, :width] = available
        coarse = padded.reshape(rows, grid, cols, grid).all(axis=(1, 3))
        route = []
        for begin, end in itertools.pairwise(waypoints):
            cells = pathfind.plan_route(coarse, [pathfind.Cell(begin.x//grid, begin.y//grid),
                                                pathfind.Cell(end.x//grid, end.y//grid)], snap_radius=0,
                                        max_expansions=100_000)
            anchors = [begin, *[pathfind.Cell(c.x*grid+grid//2, c.y*grid+grid//2) for c in cells], end]
            for a, b in itertools.pairwise(anchors):
                dense = segment(a, b)
                route.extend(dense if not route else dense[1:])
    # Keep the planner contract compatible with follow_config.parse_request.
    if len(route) > 20_000:
        raise ValueError("路线超过自动行走的 20000 点上限，请分段规划")
    validate(available, route)
    return {"mapId": map_id, "revision": snapshot.revision, "maskRevision": snapshot.revision,
            "route": [[cell.x, cell.y] for cell in route], "length": len(route), "margin": margin, "gridSize": grid}


def validate_follow(map_id: str, params: dict[str, Any]) -> int:
    snapshot = walkability.load(map_id, required=True)
    revision = integer(params.get("maskRevision", params.get("revision")), "maskRevision", 1, 2**53-1)
    if revision != snapshot.revision:
        raise ValueError("导航遮罩版本已变化，请重新规划路线")
    height, width = snapshot.mask.shape
    route = points(params.get("route"), width, height, limit=20_000)
    margin = integer(params.get("margin", 0), "margin", 0, 64)
    validate(safe_mask(snapshot, margin), route)
    return revision
