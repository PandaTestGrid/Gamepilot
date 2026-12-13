"""Strict, side-effect-free validation for navigation follow requests."""
from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any

from . import facing, tracking
from .follow_logic import FollowConfig


def number(raw: object, name: str, low: float, high: float) -> float:
    try:
        valid = type(raw) in (int, float) and math.isfinite(raw) and low <= raw <= high
    except OverflowError:
        valid = False
    if not valid:
        raise ValueError(f"{name} 必须是 {low}..{high} 内的有限数字")
    return float(raw)


def roi(raw: object) -> None:
    if not isinstance(raw, (list, tuple)) or len(raw) != 4:
        raise ValueError("roi 必须为 [x,y,width,height]")
    x, y, w, h = [number(v, "roi", 0, 1) for v in raw]
    if w <= 0 or h <= 0 or x + w > 1 + 1e-9 or y + h > 1 + 1e-9:
        raise ValueError("roi 必须在画面内且面积非零")


@dataclass(frozen=True)
class Request:
    route: tuple[tuple[float, float], ...]
    tracking: Any
    follow: FollowConfig
    facing: facing.FacingConfig | None
    center: tuple[float, float]
    radius: float
    avoidance: dict[str, Any] | None = None


def parse_request(params: dict[str, Any], width: int, height: int) -> Request:
    if params.get("calibrated") is not True:
        raise ValueError("启动前必须由用户校准确认 calibrated=true")
    raw_route = params.get("route")
    if not isinstance(raw_route, list) or not 1 <= len(raw_route) <= 20000:
        raise ValueError("route 必须包含 1..20000 个点")
    points = []
    for point in raw_route:
        if not isinstance(point, (list, tuple)) or len(point) != 2:
            raise ValueError("route 点必须为 [x,y]")
        points.append((number(point[0], "route.x", 0, width - 1), number(point[1], "route.y", 0, height - 1)))
    raw_tracking = params.get("tracking")
    if not isinstance(raw_tracking, dict):
        raise ValueError("tracking 必须是对象")
    roi(raw_tracking.get("roi"))
    config = tracking.TrackingConfig.from_dict(raw_tracking)
    joystick = params.get("joystick")
    if not isinstance(joystick, dict):
        raise ValueError("joystick 必须是对象")
    center = joystick.get("center")
    if not isinstance(center, (list, tuple)) or len(center) != 2:
        raise ValueError("joystick.center 必须为 [x,y]")
    center = tuple(number(v, "joystick.center", 0, 1) for v in center)
    radius = number(joystick.get("radius"), "joystick.radius", .01, .25)
    raw_follow = params.get("follow", {})
    if not isinstance(raw_follow, dict):
        raise ValueError("follow 必须是对象")
    mode = raw_follow.get("steeringMode", "camera-relative")
    if mode not in ("north-up", "camera-relative"):
        raise ValueError("steeringMode 无效")
    follow = FollowConfig.from_dict(raw_follow)
    facing_config = None
    if mode == "camera-relative":
        raw_facing = params.get("facing")
        if not isinstance(raw_facing, dict):
            raise ValueError("camera-relative 需要 facing 配置")
        roi(raw_facing.get("roi"))
        facing_config = facing.FacingConfig.from_dict(raw_facing)
    avoidance = params.get("avoidance")
    if avoidance is not None:
        from .follow_avoidance import validate_config
        # Image-left/right is camera-relative, never map north. Require observed
        # facing when combining route vectors with camera-space obstacle hints.
        if mode != "camera-relative":
            raise ValueError("深度避障需要相机相对控制及实时朝向配置")
        avoidance = validate_config(avoidance)
    return Request(tuple(points), config, follow, facing_config, center, radius, avoidance)
