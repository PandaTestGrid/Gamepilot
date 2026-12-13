"""Bounded, non-persistent connectivity and route analysis of mask drafts.

Only pure helpers from saved-mask routing are used: this module never calls its
saved-only planner or validation entry points and never starts physical movement.
"""
from __future__ import annotations

import base64
import itertools
import math
from typing import Any

import cv2
import numpy as np

from . import pathfind, store, walkability, walkability_route
from .walkability_ops import integer

MAX_PIXELS = 32_000_000
MAX_EXPANSIONS = 100_000
MAX_ROUTE_POINTS = 20_000
PREVIEW_SIDE = 1600


def _check_size(shape: tuple[int, ...]) -> None:
    if len(shape) != 2 or min(shape) < 1 or math.prod(shape) > MAX_PIXELS:
        raise ValueError("分析超过 3200 万像素上限，请使用较小地图")


def _endpoint(raw: Any, width: int, height: int) -> pathfind.Cell:
    if not isinstance(raw, dict):
        raise ValueError("端点必须是 {x,y} 对象")
    return pathfind.Cell(integer(raw.get("x"), "x", 0, width-1),
                         integer(raw.get("y"), "y", 0, height-1))


def _preview(labels: np.ndarray) -> tuple[str, int, int]:
    height, width = labels.shape
    scale = min(1, PREVIEW_SIDE/max(width, height))
    # Sample labels, not colors or native masks; no full-size RGB/float copy.
    # Components are always classified at full native resolution.
    preview_width, preview_height = max(1, round(width*scale)), max(1, round(height*scale))
    xs = np.arange(preview_width, dtype=np.int64)*width//preview_width
    ys = np.arange(preview_height, dtype=np.int64)*height//preview_height
    small = labels[ys[:, None], xs[None, :]].astype(np.uint32)
    # A deterministic arithmetic palette avoids a full component-count LUT.
    color = np.empty((*small.shape, 4), np.uint8)
    for channel, factor in enumerate((67, 131, 197)):
        color[:, :, channel] = 64 + (small*factor % 192).astype(np.uint8)
    color[:, :, 3] = np.where(small > 0, 210, 0)
    color[small == 0] = 0
    ok, encoded = cv2.imencode(".png", color)
    if not ok:
        raise ValueError("连通性预览编码失败")
    return "data:image/png;base64," + base64.b64encode(encoded.tobytes()).decode("ascii"), small.shape[1], small.shape[0]


def _plan(available: np.ndarray, start: pathfind.Cell, end: pathfind.Cell, grid: int) -> list[pathfind.Cell]:
    if grid == 1:
        route = pathfind.plan_route(available, [start, end], snap_radius=0, max_expansions=MAX_EXPANSIONS)
    else:
        height, width = available.shape
        rows, cols = math.ceil(height/grid), math.ceil(width/grid)
        coarse = np.zeros((rows, cols), bool)
        full_rows, full_cols = height//grid, width//grid
        # Partial edge blocks remain blocked without allocating a padded native
        # raster (which could grow by grid times on an extremely narrow map).
        if full_rows and full_cols:
            interior = available[:full_rows*grid, :full_cols*grid]
            coarse[:full_rows, :full_cols] = interior.reshape(full_rows, grid, full_cols, grid).all(axis=(1, 3))
        for name, point in (("start", start), ("end", end)):
            if not coarse[point.y//grid, point.x//grid]:
                raise ValueError(f"grid_blocked_{name}")
        cells = pathfind.plan_route(coarse, [pathfind.Cell(start.x//grid, start.y//grid),
                                            pathfind.Cell(end.x//grid, end.y//grid)],
                                   snap_radius=0, max_expansions=MAX_EXPANSIONS)
        anchors = [start, *[pathfind.Cell(c.x*grid+grid//2, c.y*grid+grid//2) for c in cells], end]
        route = []
        for a, b in itertools.pairwise(anchors):
            # Check before materializing a dense segment.
            if len(route) + max(abs(b.x-a.x), abs(b.y-a.y)) + 1 > MAX_ROUTE_POINTS:
                raise ValueError("route_limit")
            dense = walkability_route.segment(a, b)
            route.extend(dense if not route else dense[1:])
    if len(route) > MAX_ROUTE_POINTS:
        raise ValueError("route_limit")
    # Exact native endpoints; no snapping, interpolation through walls, or corner
    # cutting is accepted, even when a conservative coarse grid was requested.
    if route[0] != start or route[-1] != end:
        raise ValueError("invalid_route")
    walkability_route.validate(available, route)
    return route


def analyze(map_id: str, params: dict[str, Any]) -> dict[str, Any]:
    """Analyze an update(save=False) snapshot; route failures are result reasons.

    Malformed draft/revision/margin/grid or an oversized map raises ValueError.
    Endpoint failures return pathFound=False plus a stable reason; no endpoints
    returns endpoints_required. A successful route has reason=None. Nothing in
    this result authorizes following a draft route against a saved mask.
    """
    margin = integer(params.get("margin", 0), "margin", 0, 64)
    grid = integer(params.get("gridSize", 1), "gridSize", 1, 32)
    # Preflight before update creates native masks or applies a candidate. The
    # store enforces its image decoding limits; this stricter cap bounds analysis
    # buffers (including int32 component labels) independently of preview size.
    with store._LOCK:
        _navmap, image = store.load_map(map_id)
        _check_size(image.shape[:2])
        del image
        snapshot = walkability.update(map_id, params.get("revision"), params.get("operations"),
                                      params.get("candidate"), save=False)
    _check_size(snapshot.mask.shape)
    available = walkability_route.safe_mask(snapshot, margin)
    count, labels = cv2.connectedComponents(available.astype(np.uint8), connectivity=4, ltype=cv2.CV_32S)
    preview, preview_width, preview_height = _preview(labels)
    height, width = available.shape
    result: dict[str, Any] = {
        "mapId": map_id, "revision": snapshot.revision, "width": width, "height": height,
        "margin": margin, "gridSize": grid, "connectivityPreview": preview,
        "previewWidth": preview_width, "previewHeight": preview_height,
        "componentCount": count-1, "pathFound": False, "reason": "endpoints_required",
    }
    if "start" not in params and "end" not in params:
        return result
    endpoints = []
    for name in ("start", "end"):
        try:
            point = _endpoint(params.get(name), width, height)
        except ValueError:
            result["reason"] = f"invalid_{name}"
            return result
        if not available[point.y, point.x]:
            result["reason"] = f"blocked_{name}"
            return result
        endpoints.append(point)
    start, end = endpoints
    if labels[start.y, start.x] != labels[end.y, end.x]:
        result["reason"] = "disconnected"
        return result
    try:
        route = _plan(available, start, end, grid)
    except pathfind.PathNotFoundError as error:
        result["reason"] = "search_limit" if "上限" in str(error) else "grid_disconnected"
        return result
    except ValueError as error:
        reason = str(error)
        result["reason"] = reason if reason in ("grid_blocked_start", "grid_blocked_end", "route_limit") else "invalid_route"
        return result
    result.update(pathFound=True, reason=None, route=[[point.x, point.y] for point in route])
    return result
