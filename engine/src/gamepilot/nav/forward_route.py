"""Forward route planner: pure image-space route from the character's feet towards the screen front.

Port of the browser planner (``depth-route.ts`` and its helpers) so the same code can drive the runtime and
be shown to the user. Pure functions: no I/O, no logging, inputs are never mutated. Distances are relative
image/depth units, never metres. The pieces live in ``forward_route_*`` modules and are re-exported here.
"""
from __future__ import annotations

import dataclasses
import math
from collections.abc import Mapping, Sequence
from typing import Any

import numpy as np

from .forward_route_connector import self_start_connector
from .forward_route_grid import prepare_grid
from .forward_route_palette import build_palette, keys_match, normalize_label, pixel_codes
from .forward_route_repair import repair_ground_holes
from .forward_route_road_front import plan_on_grid
from .forward_route_search import smooth_route
from .forward_route_types import (
    REASON_FINAL_BLOCKED,
    REASON_FINAL_INVALID,
    REASON_FINAL_NO_PATH,
    REASON_NO_GROUND_MATCH,
    Point,
    PreparedGrid,
    Rect,
    RouteConfig,
    RouteResult,
    fail,
)
from .forward_route_validate import check_buffers, check_config, unit_point

__all__ = [
    "Point",
    "PreparedGrid",
    "Rect",
    "RouteConfig",
    "RouteResult",
    "ground_pixels",
    "plan_forward_route",
    "prepare_grid",
    "repair_ground_holes",
    "self_start_connector",
    "smooth_route",
    "surface_grid",
]


def _final_reason(route: RouteResult, classes: Sequence[Mapping[str, Any]], config: RouteConfig) -> str:
    ground = {normalize_label(label) for label in config.ground_classes}
    if not any(normalize_label(c["label"]) in ground for c in classes):
        return REASON_NO_GROUND_MATCH
    if route.status == "blocked":
        return REASON_FINAL_BLOCKED
    if route.status == "no_path":
        return REASON_FINAL_NO_PATH
    if route.status == "invalid":
        return REASON_FINAL_INVALID
    return route.reason if route.start_connector else ""


def _perspective(route: RouteResult, depth: np.ndarray) -> list[float]:
    dh, dw = depth.shape
    return [
        float(depth[min(dh - 1, math.floor(y * dh)), min(dw - 1, math.floor(x * dw))]) for x, y in route.points
    ]


def ground_pixels(rgba: np.ndarray, classes: Sequence[Mapping[str, Any]], config: RouteConfig) -> np.ndarray | None:
    """Bool [H, W]: pixels the segmentation calls walkable ground (same palette rule as the grid)."""
    if check_buffers(rgba, np.zeros((1, 1), np.float32), classes) or check_config(config):
        return None
    palette = build_palette(classes, config.ground_classes, config.blocked_classes)
    return keys_match(pixel_codes(rgba), palette.safe_keys)


def surface_grid(rgba: np.ndarray, classes: Sequence[Mapping[str, Any]], depth: np.ndarray,
                 config: RouteConfig) -> np.ndarray | None:
    """Display geometry: the walkable surface without clearance, so it survives clearance erosion.

    Same repair, palette, depth rules and character mask as the planner; only the inflation and the
    near-obstacle berth are left out. Never fed to the search. None when the inputs are unusable.
    """
    if check_buffers(rgba, depth, classes) or check_config(config):
        return None
    repaired = repair_ground_holes(rgba, classes, depth, config.ground_classes, config.exclusions)
    # No clearance and no near-obstacle berth: this is the floor itself, not where the route may go.
    grid = prepare_grid(repaired, classes, depth, dataclasses.replace(config, clearance=0.0, near=None))
    return None if isinstance(grid, RouteResult) else grid.safe


def plan_forward_route(rgba: np.ndarray, classes: Sequence[Mapping[str, Any]], depth: np.ndarray, anchor: Point,
                       config: RouteConfig, previous_goal: Point | None = None) -> RouteResult:
    """Plan the forward route for one frame.

    ``rgba`` is the uint8 ``[H, W, 4]`` class mask (alpha 255 = classified, 0 = unknown), ``classes`` the
    ``{"label", "color"}`` palette, ``depth`` a float32 ``[h, w]`` map (0..1, 1 = nearest, NaN allowed),
    ``anchor`` the normalized feet position and ``previous_goal`` last frame's goal (hysteresis).

    Sequence: repair small enclosed unknown holes -> safe grid (clearance inflated) -> road-front plan with
    target x 0.5 -> self-start connector when blocked and ``config.self_mask`` is set -> perspective (depth
    at every route point). ``status`` is ``ok`` / ``blocked`` / ``no_path`` / ``invalid``; ``reason`` is the
    user-facing string of the browser planner (empty on plain success, the connector note when a start
    connector was used). ``grid`` is the safe grid the search used. Bad inputs give ``invalid``, never raise.
    """
    bad = check_buffers(rgba, depth, classes) or check_config(config)
    if (bad or not unit_point(anchor)
            or (previous_goal is not None and not (len(previous_goal) == 2 and all(math.isfinite(v) for v in previous_goal)))):
        return fail("invalid", REASON_FINAL_INVALID)
    repaired = repair_ground_holes(rgba, classes, depth, config.ground_classes, config.exclusions)
    grid = prepare_grid(repaired, classes, depth, config)
    if isinstance(grid, RouteResult):
        return fail("invalid", REASON_FINAL_INVALID)
    route = plan_on_grid(repaired, classes, grid, anchor, config, 0.5, previous_goal)
    if route.status == "blocked" and config.self_mask is not None:
        route = self_start_connector(repaired, classes, depth, anchor, config, grid, config.self_mask,
                                     config.exclusions) or route
    return RouteResult(
        status=route.status,
        reason=_final_reason(route, classes, config),
        points=route.points,
        goal=route.goal,
        start_connector=route.start_connector,
        perspective=_perspective(route, depth),
        grid=grid.safe,
    )
