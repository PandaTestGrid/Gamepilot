"""One frame -> a route, and the payload the UI draws for it.

Shared by the run (RouteFollowGuard) and the preview RPC, so what you look at before you start
is computed by exactly the code that later steers the character.
"""
from __future__ import annotations

import base64
import dataclasses
import time
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

import cv2
import numpy as np

from ..core import depth_avoidance
from .forward_route_mesh import ground_segments, occlusion_segments
from .forward_route_mesh import path as mesh_path
from .forward_route_palette import color_key, keys_match, normalize_label, pixel_codes
from .geometry_floor import grow_floor
from .route_follow_sensors import Sense, Sensed

Plan = Callable[..., Any]


@dataclass(frozen=True)
class Planned:
    sensed: Sensed
    route: Any
    plan_ms: float
    # Display only (perspective grid on the ground / through the character); never steers.
    ground_mesh: str = ""
    inferred_mesh: str = ""


def _obstacle_overlay(depth: np.ndarray, ground: np.ndarray | None, config: dict[str, Any]) -> str:
    """Red/amber overlay of what the route actually avoids: close things that are not ground.

    The floor in front of the camera is the closest thing in a relatively-normalized depth map, so
    painting it red would show an obstacle that the route (correctly) walks over.
    """
    near, warning = depth_avoidance.masks(depth, config)
    if ground is not None:
        floor = cv2.resize(ground.astype(np.uint8), (depth.shape[1], depth.shape[0]), interpolation=cv2.INTER_NEAREST) > 0
        near, warning = near & ~floor, warning & ~floor
    image = np.zeros((*depth.shape, 4), np.uint8)
    image[warning] = (0, 191, 255, 255)
    image[near] = (0, 0, 255, 255)
    ok, encoded = cv2.imencode(".png", image)
    if not ok:
        raise RuntimeError("避障 PNG 编码失败")
    return "data:image/png;base64," + base64.b64encode(encoded.tobytes()).decode("ascii")


_FLOOR = {"label": "floor", "color": "#28dc28"}
_FLOOR_PIXEL = (40, 220, 40, 255)


def ground_source(sensed: Sensed, route: dict[str, Any]) -> tuple[Sensed, tuple[str, ...], tuple[str, ...]]:
    """The mask, ground labels and blocked labels the planner should use for the chosen ground source.

    segmentation: the model's mask as is.
    geometry:     the floor grown from the feet over the depth map; the segmentation model is not used.
    fused:        that geometric floor, minus what the segmentation model calls an obstacle.
    Anything not confirmed as floor is unknown to the planner, so doubt means "not walkable".
    """
    source = route.get("source", "segmentation")
    if source == "segmentation":
        return sensed, route["ground"], route["blocked"]
    floor = grow_floor(sensed.depth.astype(np.float64), route["feet"])
    if source == "geometry":
        walkable = floor
    else:
        height, width = sensed.rgba.shape[:2]
        floor = cv2.resize(floor.astype(np.uint8), (width, height), interpolation=cv2.INTER_NEAREST) > 0
        blocked = {normalize_label(label) for label in route["blocked"]}
        keys = {color_key(item["color"]) for item in sensed.classes if normalize_label(item["label"]) in blocked} - {None}
        walkable = floor & ~keys_match(pixel_codes(sensed.rgba), keys) if keys else floor
    mask = np.zeros((*walkable.shape, 4), np.uint8)
    mask[walkable] = _FLOOR_PIXEL
    return dataclasses.replace(sensed, rgba=mask, classes=[_FLOOR]), ("floor",), ()


def self_mask(avoidance: dict[str, Any]) -> tuple[float, float, float, float] | None:
    """Character mask exactly as the avoidance applies it: omitted maskEnabled means enabled."""
    cfg = avoidance["config"]
    if cfg.get("maskEnabled", True) is False:
        return None
    return cfg["maskLeft"], cfg["maskTop"], cfg["maskRight"], cfg["maskBottom"]


def default_plan(*args: Any, **kwargs: Any) -> Any:
    from .forward_route import plan_forward_route
    return plan_forward_route(*args, **kwargs)


def plan_frame(image: np.ndarray, *, sense: Sense, plan: Plan | None, route: dict[str, Any],
               avoidance: dict[str, Any], previous_goal: tuple[float, float] | None = None) -> Planned:
    """Sense, then plan a route that goes around everything the avoidance calls a near obstacle.

    `avoidance` is the validated {"backend", "config"}; the near-obstacle mask is derived from
    the same depth and the same thresholds/regions that colour the red overlay.
    """
    from .forward_route import RouteConfig, ground_pixels, surface_grid
    sensed = sense(image)
    started = time.perf_counter()
    sensed, ground, blocked = ground_source(sensed, route)
    config = RouteConfig(ground_classes=ground, blocked_classes=blocked,
                         exclusions=route["exclusions"], self_mask=self_mask(avoidance),
                         near=depth_avoidance.near_mask(sensed.depth, avoidance["config"]))
    result = (plan or default_plan)(sensed.rgba, sensed.classes, sensed.depth, route["feet"], config,
                                    previous_goal=previous_goal)
    ground_mesh = inferred_mesh = ""
    surface = surface_grid(sensed.rgba, sensed.classes, sensed.depth, config)
    if surface is not None:
        ground_mesh = mesh_path(ground_segments(surface, sensed.depth))
        if config.self_mask is not None:
            inferred_mesh = mesh_path(occlusion_segments(surface, sensed.depth, config.self_mask, route["feet"],
                                                         config.exclusions))
    # The worker paints near/warning over everything; here it shows only what the planner avoids.
    sensed = dataclasses.replace(sensed, avoidance_image=_obstacle_overlay(
        sensed.depth, ground_pixels(sensed.rgba, sensed.classes, config), avoidance["config"]))
    return Planned(sensed, result, (time.perf_counter() - started) * 1000, ground_mesh, inferred_mesh)


def _pairs(points: Any) -> list[list[float]]:
    return [[round(x, 4), round(y, 4)] for x, y in points]


def route_view(planned: Planned, *, command: tuple[float, float], age_ms: int, latency_ms: int,
               cycle_ms: float | None, control: dict[str, Any] | None) -> dict[str, Any]:
    """The route, the frame it was planned on and how it is being followed, for the preview."""
    route, sensed = planned.route, planned.sensed
    grid = None
    if getattr(route, "grid", None) is not None:
        safe = np.asarray(route.grid, dtype=np.uint8)
        grid = {"width": int(safe.shape[1]), "height": int(safe.shape[0]),
                "data": base64.b64encode(safe.tobytes()).decode("ascii")}
    height, width = sensed.rgba.shape[:2]
    return {"status": route.status, "reason": route.reason,
            "goal": None if route.goal is None else [round(route.goal[0], 4), round(route.goal[1], 4)],
            "points": _pairs(route.points),
            "startConnector": None if route.start_connector is None else _pairs(route.start_connector),
            "perspective": None if route.perspective is None else [round(v, 4) for v in route.perspective],
            "grid": grid, "groundMesh": planned.ground_mesh, "inferredGroundMesh": planned.inferred_mesh,
            "size": [int(width), int(height)],
            "depthSize": [int(sensed.depth.shape[1]), int(sensed.depth.shape[0])],
            "command": [command[0], command[1]],
            "ageMs": age_ms, "latencyMs": latency_ms,
            "timings": {"depthMs": round(sensed.depth_ms), "segmentationMs": round(sensed.segmentation_ms),
                        "segmentationWaitMs": round(sensed.segmentation_wait_ms),
                        "planMs": round(planned.plan_ms, 1),
                        "cycleMs": None if cycle_ms is None else round(cycle_ms)},
            # Why the character is or is not moving right now; null in a preview, which steers nothing.
            "control": control,
            "depthImage": sensed.depth_image, "avoidanceImage": sensed.avoidance_image,
            "avoidance": sensed.analysis}
