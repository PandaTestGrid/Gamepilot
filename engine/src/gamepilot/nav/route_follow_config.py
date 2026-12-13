"""Validation of the `routeFollow` block of a target-follow start request."""
from __future__ import annotations

import base64
import math
from typing import Any

import cv2
import numpy as np

from ..core.segmentation_output import validate as validate_segmentation

_KEYS = {"segmentation", "groundClasses", "blockedClasses", "feet", "groundSource"}
# Where "ground" comes from: the segmentation model, depth geometry alone (no segmentation call at all),
# or geometry with the segmentation model vetoing what it calls an obstacle.
GROUND_SOURCES = ("segmentation", "geometry", "fused")
# Placeholder frame so the per-frame segmentation validator can run at start time.
_PROBE = "data:image/png;base64," + base64.b64encode(
    cv2.imencode(".png", np.zeros((2, 2, 3), np.uint8))[1].tobytes()).decode("ascii")


def _labels(value: Any, name: str, *, required: bool) -> tuple[str, ...]:
    if not isinstance(value, list) or len(value) > 64 or any(not isinstance(item, str) or not item.strip() for item in value):
        raise ValueError(f"routeFollow.{name} 必须是最多 64 个非空字符串")
    if required and not value:
        raise ValueError(f"routeFollow.{name} 至少需要 1 个类别")
    return tuple(item.strip() for item in value)


def parse_route_follow(value: Any) -> dict[str, Any]:
    """Return {segmentation, ground, blocked, source, feet, exclusions}; raise ValueError otherwise.

    Exclusions come from the segmentation template ([x,y,w,h]) and are converted to the
    planner's [left,top,right,bottom]; they are never configured twice.
    """
    if not isinstance(value, dict) or set(value) - _KEYS:
        raise ValueError("routeFollow 必须是对象且不含未知配置项")
    source = value.get("groundSource", "segmentation")
    if source not in GROUND_SOURCES:
        raise ValueError("routeFollow.groundSource 必须是 segmentation、geometry 或 fused")
    template = value.get("segmentation")
    if source == "geometry":
        # Geometry never calls the segmentation model, so it needs none of its configuration.
        template, checked = None, {"exclusions": []}
        ground = _labels(value.get("groundClasses", []), "groundClasses", required=False)
        blocked = _labels(value.get("blockedClasses", []), "blockedClasses", required=False)
    else:
        if not isinstance(template, dict):
            raise ValueError("routeFollow.segmentation 必须是分割请求模板")
        # image/targetId are supplied per frame; everything else must already be valid now.
        checked = validate_segmentation({**template, "image": _PROBE, "targetId": "route"})
        # segmentation takes its ground from the model; fused takes it from geometry and uses the model
        # only to name obstacles, so each source requires exactly the classes it acts on.
        ground = _labels(value.get("groundClasses", []), "groundClasses", required=source == "segmentation")
        blocked = _labels(value.get("blockedClasses", []), "blockedClasses", required=source == "fused")
    feet = value.get("feet")
    if (not isinstance(feet, (list, tuple)) or len(feet) != 2
            or any(isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v) or not 0 <= v <= 1 for v in feet)):
        raise ValueError("routeFollow.feet 必须是画面内的 [x,y]")
    exclusions = tuple((x, y, min(1.0, x + w), min(1.0, y + h)) for x, y, w, h in checked["exclusions"])
    # Keep the caller's template (not the decoded probe) as the per-frame request base.
    base = None if template is None else {key: template[key] for key in template if key not in ("image", "targetId")}
    return {"segmentation": base, "ground": ground, "blocked": blocked, "source": source,
            "feet": (float(feet[0]), float(feet[1])), "exclusions": exclusions}
