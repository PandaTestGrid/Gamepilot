"""Route polyline -> digital 8-way direction for keyboard movement."""
from __future__ import annotations

import itertools
import math
from collections.abc import Sequence

Point = tuple[float, float]

# How far ahead of the feet the aim point sits, in image heights. Far enough to ignore the
# staircase of the first few vertices, near enough to still cut a corner at an obstacle.
LOOKAHEAD = 0.2
# Share of the unit direction a key must reach to be pressed, and to stay pressed. The gap
# is the hysteresis: a direction hovering near a threshold must not toggle a key per frame.
PRESS = 0.38
RELEASE = 0.26


def lookahead_point(points: Sequence[Point], aspect: float, distance: float = LOOKAHEAD) -> Point:
    """Point `distance` image-heights along the polyline (the last point if it is shorter).

    Distances are measured in height units so a 16:9 frame is not stretched horizontally.
    """
    remaining = distance
    for (ax, ay), (bx, by) in itertools.pairwise(points):
        leg = math.hypot((bx - ax) * aspect, by - ay)
        if leg >= remaining and leg > 0:
            t = remaining / leg
            return ax + (bx - ax) * t, ay + (by - ay) * t
        remaining -= leg
    return points[-1]


class RouteSteering:
    """Stateful so that key presses are stable between frames."""

    def __init__(self) -> None:
        self._x = 0
        self._y = 0

    def reset(self) -> None:
        self._x = self._y = 0

    def direction(self, points: Sequence[Point], aspect: float) -> tuple[float, float]:
        """(dx, dy) in {-1, 0, 1}; screen up is negative y. (0, 0) when there is no heading."""
        if len(points) < 2 or not aspect > 0:
            self.reset()
            return 0.0, 0.0
        sx, sy = points[0]
        tx, ty = lookahead_point(points, aspect)
        vx, vy = (tx - sx) * aspect, ty - sy
        length = math.hypot(vx, vy)
        if length < 1e-9:
            self.reset()
            return 0.0, 0.0
        self._x = self._axis(vx / length, self._x)
        self._y = self._axis(vy / length, self._y)
        return float(self._x), float(self._y)

    @staticmethod
    def _axis(share: float, current: int) -> int:
        held = current != 0 and (share > 0) == (current > 0)
        if abs(share) >= (RELEASE if held else PRESS):
            return 1 if share > 0 else -1
        return 0
