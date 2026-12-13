"""Bounded camera swipe actuator; shares target run owner, never owns navigation."""
from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any

DEADZONE = .08


def _number(value: Any, name: str, low: float, high: float) -> float:
    if type(value) not in (int, float) or not math.isfinite(value) or not low <= value <= high:
        raise ValueError(f"camera.{name} 必须为 {low}..{high} 内有限数字")
    return float(value)


@dataclass(frozen=True)
class CameraConfig:
    roi: tuple[float, float, float, float]
    invert_x: bool = False
    max_step: float = .04

    @classmethod
    def from_dict(cls, value: Any) -> CameraConfig:
        if not isinstance(value, dict) or set(value) - {"roi", "invertX", "maxStep"}:
            raise ValueError("camera 必须包含 roi，可选 invertX/maxStep")
        raw = value.get("roi")
        if not isinstance(raw, (list, tuple)) or len(raw) != 4:
            raise ValueError("camera.roi 必须为 [x,y,width,height]")
        x, y, w, h = (_number(v, "roi", 0, 1) for v in raw)
        if w <= 0 or h <= 0 or x + w > 1 or y + h > 1:
            raise ValueError("camera.roi 必须在画面内且非空")
        invert = value.get("invertX", False)
        if type(invert) is not bool:
            raise ValueError("camera.invertX 必须是布尔值")
        return cls((x, y, w, h), invert, _number(value.get("maxStep", .04), "maxStep", .01, .15))

    @property
    def center(self) -> tuple[float, float]:
        x, y, w, h = self.roi
        return x + w / 2, y + h / 2


def camera_movement(config: CameraConfig, target_x: float) -> tuple[float, float, float, float] | None:
    """Return normalized start/end. Right target defaults to a left camera swipe."""
    target_x = _number(target_x, "targetX", 0, 1)
    error = target_x - .5
    if abs(error) <= DEADZONE + 1e-12:
        return None
    cx, cy = config.center
    x, _, w, _ = config.roi
    step = min(config.max_step, abs(error)) * (-1 if error > 0 else 1)
    if config.invert_x:
        step = -step
    return cx, cy, min(x + w, max(x, cx + step)), cy


def camera_drag(session: Any, owner: str, config: CameraConfig, target_x: float, stop_event: Any) -> bool:
    """Send pointer1 DOWN/MOVE/UP; caller serializes against stop/input ownership.

    Returns false for deadzone/cancellation. UP is attempted even when DOWN or
    MOVE fails; release failures propagate rather than silently reporting success.
    Never sends owner-wide release, which would lift a held movement joystick.
    """
    if stop_event.is_set():
        return False
    movement = camera_movement(config, target_x)
    if movement is None:
        return False
    cx, cy, tx, ty = movement
    if stop_event.is_set():
        return False

    def touch(phase: str, x: float, y: float) -> None:
        session.realtime_input(owner, {"type": "touch", "phase": phase, "pointerId": 1, "x": x, "y": y})

    try:
        touch("down", cx, cy)
        if stop_event.is_set():
            return False
        touch("move", tx, ty)
        stop_event.wait(.08)
        return True
    finally:
        touch("up", tx, ty)
