"""Continuous native-mask segment safety shared by navigation entry points."""
from __future__ import annotations

import itertools
import math
from collections.abc import Callable
from typing import Any

from . import walkability, walkability_route


def motion_guard(map_id: str, params: dict[str, Any]) -> Callable[[tuple[float, float], tuple[float, float]], None]:
    """Capture saved native cells + clearance, never the localization image.

    Visit every cell touched by the continuous segment, including both sides of
    grid boundaries/corners. Rounding just the pose and rasterizing that line
    can miss a blocked cell when localization has fractional coordinates.
    """
    snapshot = walkability.load(map_id, required=True)
    available = walkability_route.safe_mask(snapshot, params.get("margin", 0))
    height, width = available.shape

    def check(pose: tuple[float, float], target: tuple[float, float]) -> None:
        for x, y in (pose, target):
            if not (math.isfinite(x) and math.isfinite(y) and 0 <= x <= width-1 and 0 <= y <= height-1):
                raise ValueError("移动目标或当前位置超出导航遮罩")
        x, y = pose
        dx, dy = target[0]-x, target[1]-y
        times = {0.0, 1.0}
        for start, delta in ((x, dx), (y, dy)):
            if delta:
                low, high = sorted((start, start+delta))
                for cell in range(math.ceil(low-.5), math.floor(high-.5)+1):
                    times.add(max(0.0, min(1.0, (cell+.5-start)/delta)))
        ordered = sorted(times)
        samples = [*ordered, *((a+b)/2 for a, b in itertools.pairwise(ordered))]
        for fraction in samples:
            px, py = x+fraction*dx, y+fraction*dy
            # Cells are centered on integer native pixels; a boundary belongs
            # to both neighbors, conservatively forbidding corner squeezing.
            for cy in {math.floor(py+.5-1e-9), math.floor(py+.5+1e-9)}:
                for cx in {math.floor(px+.5-1e-9), math.floor(px+.5+1e-9)}:
                    if not (0 <= cx < width and 0 <= cy < height and available[cy, cx]):
                        raise ValueError("当前移动线段经过未知或阻挡区域，已停止寻路")
    return check

