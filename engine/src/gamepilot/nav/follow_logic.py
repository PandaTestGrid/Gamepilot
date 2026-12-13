"""Pure, deterministic waypoint following; angles are degrees, north=0 clockwise.

The caller owns localization, camera-heading provenance, joystick IO and scheduling.
No waypoint is skipped by lookahead: steering is clamped to the current segment's
endpoint, so a large lookahead cannot cut a corner. A one-point path is a valid
goal; an empty path is invalid. ``targetIndex`` is zero-based (last index on arrival).
"""

from __future__ import annotations

import math
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, fields
from typing import Literal

FollowState = Literal["running", "arrived", "stuck", "timeout", "lost", "error", "paused"]
Point = tuple[float, float]


def _number(value: object, name: str) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ValueError(f"{name}: expected finite number")
    try:
        result = float(value)
    except OverflowError as exc:
        raise ValueError(f"{name}: expected finite number") from exc
    if not math.isfinite(result):
        raise ValueError(f"{name}: expected finite number")
    return result


def _point(value: object, name: str) -> Point:
    if not isinstance(value, (tuple, list)) or len(value) != 2:
        raise ValueError(f"{name}: expected (x, y)")
    return _number(value[0], name), _number(value[1], name)


@dataclass(frozen=True)
class FollowConfig:
    tolerance: float = 12
    lookahead: float = 30
    stuckSeconds: float = 5  # noqa: N815
    maxSeconds: float = 120  # noqa: N815
    steeringMode: Literal["north-up", "camera-relative"] = "camera-relative"  # noqa: N815
    directionOffset: float = 0  # noqa: N815

    def __post_init__(self) -> None:
        for name, low, high in (
            ("tolerance", 2, 200),
            ("lookahead", 2, 300),
            ("stuckSeconds", 1, 30),
            ("maxSeconds", 1, 600),
        ):
            value = _number(getattr(self, name), name)
            if not low <= value <= high:
                raise ValueError(f"{name}: expected number in [{low}, {high}]")
        _number(self.directionOffset, "directionOffset")
        if not isinstance(self.steeringMode, str) or self.steeringMode not in ("north-up", "camera-relative"):
            raise ValueError("steeringMode: expected north-up or camera-relative")

    @classmethod
    def from_dict(cls, raw: Mapping[str, object]) -> FollowConfig:
        """Validate wire names, reject unknown keys; omitted values use defaults."""
        if not isinstance(raw, Mapping) or set(raw) - {field.name for field in fields(cls)}:
            raise ValueError("config: expected known FollowConfig fields")
        return cls(**raw)  # type: ignore[arg-type]


@dataclass(frozen=True)
class Command:
    dx: float
    dy: float
    targetIndex: int  # noqa: N815
    distance: float | None
    state: FollowState
    error: str | None = None


class Follower:
    """Stateful pure logic, with all time supplied by the caller.

    ``lost`` is recoverable and immediately clears movement/stuck history. Other
    stop states are latched until ``reset()``. Timeout counts unpaused time from
    the first step (including localization loss); pause freezes both clocks.
    Stuck means less than 1px displacement from an anchor for stuckSeconds of
    observed, commanded movement. Missing samples never count toward stuck.
    ``directionOffset`` is added to the final joystick heading in either mode.
    """

    def __init__(self, path: Sequence[Point], config: FollowConfig | None = None) -> None:
        if not isinstance(path, (list, tuple)) or not path:
            raise ValueError("path: expected non-empty waypoint array")
        self.path = tuple(_point(point, "path point") for point in path)
        if config is not None and not isinstance(config, FollowConfig):
            raise ValueError("config: expected FollowConfig")
        self.config = config if config is not None else FollowConfig()
        self.reset()

    def reset(self) -> None:
        """Restart the same immutable path; first subsequent call starts clocks."""
        self._index = 0
        self._last_time: float | None = None
        self._elapsed = 0.0
        self._stuck = 0.0
        self._anchor: Point | None = None
        self._moving = False
        self._paused = False
        self._terminal: Command | None = None
        self._distance: float | None = None

    def _clock(self, now: float) -> float:
        current = _number(now, "now")
        if self._last_time is not None and current < self._last_time:
            raise ValueError("now: monotonic time moved backwards")
        delta = 0.0 if self._last_time is None else current - self._last_time
        self._last_time = current
        if not self._paused:
            self._elapsed += delta
        return delta

    def _zero(self, state: FollowState, error: str | None = None) -> Command:
        self._moving = False
        command = Command(0.0, 0.0, self._index, self._distance, state, error)
        if state in ("arrived", "stuck", "timeout", "error"):
            self._terminal = command
        return command

    def pause(self, now: float) -> Command:
        """Release movement immediately. Idempotent; never revives terminal state."""
        if self._terminal is not None:
            return self._terminal
        try:
            self._clock(now)
        except ValueError as exc:
            return self._zero("error", str(exc))
        self._paused = True
        self._anchor = None
        self._stuck = 0.0
        return self._zero("paused")

    def resume(self, now: float) -> Command:
        """Unpause without movement; next step needs fresh pose and camera heading."""
        if self._terminal is not None:
            return self._terminal
        try:
            self._clock(now)
        except ValueError as exc:
            return self._zero("error", str(exc))
        self._paused = False
        return self._zero("lost", "fresh pose required")

    def step(self, pose: Point | None, facing: float | None, now: float) -> Command:
        if self._terminal is not None:
            return self._terminal
        try:
            delta = self._clock(now)
        except ValueError as exc:
            return self._zero("error", str(exc))
        if self._paused:
            return self._zero("paused")
        try:
            current = _point(pose, "pose")
            camera = None if facing is None else _number(facing, "facing")
            if self.config.steeringMode == "camera-relative" and camera is None:
                raise ValueError("camera facing required")
        except ValueError as exc:
            self._anchor = None
            self._stuck = 0.0
            self._distance = None
            return self._zero("lost", str(exc))

        previous_index = self._index
        while True:
            target = self.path[self._index]
            dx, dy = target[0] - current[0], target[1] - current[1]
            self._distance = math.hypot(dx, dy)
            if not math.isfinite(self._distance):
                return self._zero("error", "pose delta overflow")
            if self._distance > self.config.tolerance:
                break
            if self._index == len(self.path) - 1:
                return self._zero("arrived")
            self._index += 1

        if self._elapsed >= self.config.maxSeconds:
            return self._zero("timeout")
        if self._anchor is None or previous_index != self._index or math.dist(current, self._anchor) >= 1.0:
            self._anchor = current
            self._stuck = 0.0
        elif self._moving:
            self._stuck += delta
        if self._stuck >= self.config.stuckSeconds:
            return self._zero("stuck")

        # Clamping lookahead to the current waypoint preserves every path corner.
        # Unit joystick magnitude makes the positive lookahead length cancel out.
        theta = math.atan2(dx, -dy)
        if self.config.steeringMode == "camera-relative":
            theta -= math.radians(camera % 360)  # type: ignore[operator]
        theta += math.radians(self.config.directionOffset % 360)
        self._moving = True
        return Command(math.sin(theta), -math.cos(theta), self._index, self._distance, "running")
