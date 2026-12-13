"""Narrow extension device input: one normalized tap on a connected device, nothing else."""

from __future__ import annotations

import math
import threading
import time
from typing import Any

#: 两次点击之间的最短间隔（秒）：扩展再快也不会把触控通道刷爆。
MIN_INTERVAL = 0.15


def _unit(value: Any, name: str) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        raise ValueError(f"Invalid {name}")
    if not 0 <= value <= 1:
        raise ValueError(f"{name} must be within 0–1")
    return float(value)


class DeviceInputService:
    """只做归一化坐标点击；不提供滑动、按键、文字或任何读取能力。"""

    def __init__(self, sessions, *, clock=time.monotonic, sleep=time.sleep):
        self.sessions = sessions
        self._clock = clock
        self._sleep = sleep
        self._lock = threading.Lock()
        self._last = 0.0

    def tap(self, payload, cancel=None):
        if not isinstance(payload, dict) or set(payload) != {"deviceId", "x", "y"}:
            raise ValueError("Invalid tap parameters")
        device_id = payload["deviceId"]
        if not isinstance(device_id, str) or not device_id or len(device_id) > 256:
            raise ValueError("Invalid deviceId")
        x, y = _unit(payload["x"], "x"), _unit(payload["y"], "y")
        with self._lock:
            wait = MIN_INTERVAL - (self._clock() - self._last)
            if wait > 0:
                self._sleep(wait)
            if cancel is not None and cancel.is_set():
                raise RuntimeError("Extension device input cancelled")
            session = self.sessions.get(device_id)
            session.tap(x, y)
            self._last = self._clock()
        return {"tapped": True}
