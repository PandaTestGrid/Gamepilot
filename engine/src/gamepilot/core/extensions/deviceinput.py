"""Extension device input through the host's serialized input path."""

from __future__ import annotations

import math
import threading
import time
from typing import Any

from ..ports import SUPPORTED_KEYS

#: 两次触控手势之间的最短间隔（秒）：扩展再快也不会把触控通道刷爆。
MIN_INTERVAL = 0.15
DEFAULT_SWIPE_SECONDS = 0.3
MAX_TEXT_LENGTH = 4096


def _unit(value: Any, name: str) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        raise ValueError(f"Invalid {name}")
    if not 0 <= value <= 1:
        raise ValueError(f"{name} must be within 0–1")
    return float(value)


def _payload(payload: Any, required: set[str], optional: set[str] = frozenset()) -> dict:
    if not isinstance(payload, dict):
        raise ValueError("Invalid parameters")
    keys = set(payload)
    if not required <= keys or keys - required - set(optional):
        raise ValueError("Invalid parameters")
    device_id = payload["deviceId"]
    if not isinstance(device_id, str) or not device_id or len(device_id) > 256:
        raise ValueError("Invalid deviceId")
    return payload


class DeviceInputService:
    """Validated device actions serialized on one host input channel."""

    def __init__(self, sessions, *, clock=time.monotonic, sleep=time.sleep):
        self.sessions = sessions
        self._clock = clock
        self._sleep = sleep
        self._lock = threading.Lock()
        self._last = 0.0

    def _session(self, device_id: str):
        return self.sessions.get(device_id)

    def _check_cancel(self, cancel) -> None:
        if cancel is not None and cancel.is_set():
            raise RuntimeError("Extension device input cancelled")

    def _gesture(self, payload, action, cancel):
        self._check_cancel(cancel)
        with self._lock:
            wait = MIN_INTERVAL - (self._clock() - self._last)
            if wait > 0:
                self._sleep(wait)
            self._check_cancel(cancel)
            session = self._session(payload["deviceId"])
            action(session)
            self._last = self._clock()
        return {}

    def tap(self, payload, cancel=None):
        payload = _payload(payload, {"deviceId", "x", "y"})
        x, y = _unit(payload["x"], "x"), _unit(payload["y"], "y")
        return self._gesture(payload, lambda session: session.tap(x, y), cancel)

    def swipe(self, payload, cancel=None):
        payload = _payload(payload, {"deviceId", "x1", "y1", "x2", "y2"}, {"durationMs"})
        x1, y1 = _unit(payload["x1"], "x1"), _unit(payload["y1"], "y1")
        x2, y2 = _unit(payload["x2"], "x2"), _unit(payload["y2"], "y2")
        duration = DEFAULT_SWIPE_SECONDS
        if "durationMs" in payload:
            value = payload["durationMs"]
            if type(value) is not int or not 1 <= value <= 60000:
                raise ValueError("durationMs must be an integer within 1–60000")
            duration = value / 1000
        return self._gesture(payload, lambda session: session.swipe(x1, y1, x2, y2, duration), cancel)

    def press(self, payload, cancel=None):
        payload = _payload(payload, {"deviceId", "key"})
        key = payload["key"]
        if not isinstance(key, str) or key not in SUPPORTED_KEYS:
            raise ValueError("Invalid key")
        self._check_cancel(cancel)
        with self._lock:
            self._check_cancel(cancel)
            self._session(payload["deviceId"]).press(key)
        return {}

    def text(self, payload, cancel=None):
        payload = _payload(payload, {"deviceId", "text"})
        value = payload["text"]
        if not isinstance(value, str) or len(value) > MAX_TEXT_LENGTH:
            raise ValueError("text must be a string of at most 4096 characters")
        self._check_cancel(cancel)
        with self._lock:
            self._check_cancel(cancel)
            self._session(payload["deviceId"]).text(value)
        return {}

    def _app(self, payload, cancel, action):
        payload = _payload(payload, {"deviceId", "appId"})
        app_id = payload["appId"]
        if not isinstance(app_id, str) or not app_id or len(app_id) > 256:
            raise ValueError("Invalid appId")
        self._check_cancel(cancel)
        with self._lock:
            self._check_cancel(cancel)
            session = self._session(payload["deviceId"])
            with session.lock:
                controller = session.controller
            action(controller, app_id)
        return {}

    def launch(self, payload, cancel=None):
        return self._app(payload, cancel, lambda controller, app_id: controller.launch_app(app_id))

    def stop(self, payload, cancel=None):
        return self._app(payload, cancel, lambda controller, app_id: controller.stop_app(app_id))
