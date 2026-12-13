"""Shared data types and reason strings of the forward route planner (pure data, no logic)."""
from __future__ import annotations

from dataclasses import dataclass, field

import numpy as np

Point = tuple[float, float]
# Normalized (left, top, right, bottom), not (x, y, width, height).
Rect = tuple[float, float, float, float]

# Reason strings are kept verbatim from the TypeScript planner.
REASON_INVALID_INPUT = "Invalid image dimensions, RGBA/depth buffers, classes or normalized endpoints."
REASON_INVALID_CONFIG = "Invalid route configuration or class metadata."
REASON_INVALID_ENDPOINTS = "Invalid endpoints."
REASON_START_GOAL_BLOCKED = "Start or goal is not on confirmed ground with valid depth and clearance."
REASON_SEARCH_OK = "Image-space candidate on confirmed ground; relative depth only, no movement control."
REASON_SEARCH_NO_PATH = "No connected safe image-space route; unknown or blocked regions are never bridged."
REASON_NO_START = "人物脚底前方未识别到路面"
REASON_NO_FRONT = "无法沿路面通向前沿"
REASON_CONNECTOR = "脚底短连接仅为自身占位推测，未验证可通行；后续路线使用原安全网格。"
REASON_NO_GROUND_MATCH = "请配置匹配分割类别的可通行用途"
REASON_FINAL_BLOCKED = "未找到可通行的起点"
REASON_FINAL_NO_PATH = "前方无可行路线"
REASON_FINAL_INVALID = "路线感知数据无效"


@dataclass(frozen=True)
class RouteConfig:
    """Planner configuration. Ground/blocked lists hold category ids (already derived by the caller)."""

    ground_classes: tuple[str, ...]
    blocked_classes: tuple[str, ...] = ()
    exclusions: tuple[Rect, ...] = ()
    self_mask: Rect | None = None
    clearance: float = 0.015
    grid_width: int = 80
    # Depth-shaped bool: pixels the depth avoidance already calls a near obstacle (same
    # geometry and thresholds as its red overlay). Any such pixel makes its grid cell unwalkable,
    # so the route goes around what the avoidance would stop for, instead of the two disagreeing.
    near: np.ndarray | None = field(default=None, compare=False)


@dataclass
class RouteResult:
    """Planner output. ``grid`` is the clearance-inflated safe grid ``[gh, gw]`` that the search used."""

    status: str
    reason: str
    points: list[Point] = field(default_factory=list)
    goal: Point | None = None
    start_connector: list[Point] | None = None
    perspective: list[float] | None = None
    grid: np.ndarray | None = None


@dataclass(frozen=True)
class PreparedGrid:
    """Safety/cost grid. ``sx``/``sy`` are source pixels per cell; ``safe`` is bool ``[height, width]``."""

    width: int
    height: int
    sx: float
    sy: float
    safe: np.ndarray
    costs: np.ndarray


def fail(status: str, reason: str) -> RouteResult:
    """A result without geometry."""
    return RouteResult(status=status, reason=reason)
