"""Input validation of the forward route planner: returns a reason string, never raises."""
from __future__ import annotations

import math
from collections.abc import Mapping, Sequence
from typing import Any

import numpy as np

from .forward_route_types import REASON_INVALID_CONFIG, REASON_INVALID_INPUT, RouteConfig

MAX_PIXELS = 16_777_216
MAX_CLASSES = 65_536
MAX_EXCLUSIONS = 1024


def _number(value: Any) -> bool:
    return isinstance(value, (int, float, np.integer, np.floating)) and not isinstance(value, bool) and math.isfinite(value)


def unit_point(point: Any) -> bool:
    """Two finite numbers inside 0..1."""
    return isinstance(point, Sequence) and not isinstance(point, str) and len(point) == 2 and all(
        _number(v) and 0 <= v <= 1 for v in point
    )


def valid_rect(rect: Any) -> bool:
    """Four numbers in 0..1 with left < right and top < bottom."""
    return (
        isinstance(rect, Sequence) and not isinstance(rect, str) and len(rect) == 4
        and all(_number(v) and 0 <= v <= 1 for v in rect) and rect[0] < rect[2] and rect[1] < rect[3]
    )


def _valid_size(width: int, height: int) -> bool:
    return width > 0 and height > 0 and width * height <= MAX_PIXELS


def check_buffers(rgba: Any, depth: Any, classes: Any) -> str | None:
    """Reason when the pixel buffers or class list are unusable, else ``None``."""
    if not isinstance(rgba, np.ndarray) or rgba.dtype != np.uint8 or rgba.ndim != 3 or rgba.shape[2] != 4:
        return REASON_INVALID_INPUT
    if not isinstance(depth, np.ndarray) or depth.dtype != np.float32 or depth.ndim != 2:
        return REASON_INVALID_INPUT
    if not _valid_size(rgba.shape[1], rgba.shape[0]) or not _valid_size(depth.shape[1], depth.shape[0]):
        return REASON_INVALID_INPUT
    if not isinstance(classes, Sequence) or isinstance(classes, str):
        return REASON_INVALID_INPUT
    if len(classes) > MAX_CLASSES or not all(isinstance(c, Mapping) and isinstance(c.get("label"), str) for c in classes):
        return REASON_INVALID_CONFIG
    return None


def check_config(config: Any) -> str | None:
    """Reason when the route configuration is unusable, else ``None``."""
    if not isinstance(config, RouteConfig):
        return REASON_INVALID_CONFIG
    if not _number(config.clearance) or not 0 <= config.clearance <= 1 or not _number(config.grid_width):
        return REASON_INVALID_CONFIG
    for labels in (config.ground_classes, config.blocked_classes):
        if isinstance(labels, str) or not isinstance(labels, Sequence) or not all(isinstance(v, str) for v in labels):
            return REASON_INVALID_CONFIG
    exclusions = config.exclusions
    if not isinstance(exclusions, Sequence) or len(exclusions) > MAX_EXCLUSIONS or not all(valid_rect(r) for r in exclusions):
        return REASON_INVALID_CONFIG
    mask = config.self_mask
    if mask is not None and not (isinstance(mask, Sequence) and len(mask) == 4 and all(_number(v) for v in mask)):
        return REASON_INVALID_CONFIG
    near = config.near
    if near is not None and not (isinstance(near, np.ndarray) and near.dtype == np.bool_ and near.ndim == 2
                                 and _valid_size(near.shape[1], near.shape[0])):
        return REASON_INVALID_CONFIG
    return None
