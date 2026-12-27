"""Foreground agent pointer lifetime, separate from per-tool input leases."""

from __future__ import annotations

import ctypes
import threading
from typing import Any

from ..core.action_exec import ActionCancelledError
from . import win32_input
from .win32_api import _POINT, MOUSEEVENTF_MOVE

# The monitor only needs an active/inactive bit; no mouse positions are logged.
_armed: set[str] = set()


def active_pointer() -> str | None:
    return next(iter(_armed), None)


def position(api: Any) -> tuple[int, int] | None:
    point = _POINT()
    if api.user32.GetCursorPos(ctypes.byref(point)):
        return int(point.x), int(point.y)
    return None


class AgentPointer:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self.owner: str | None = None
        self._original: tuple[int, int] | None = None
        self._last: tuple[int, int] | None = None
        self._revoked: str | None = None

    def begin(self, owner: str) -> None:
        with self._lock:
            if self._revoked == owner:
                raise RuntimeError("用户已接管鼠标")
            if _armed and owner not in _armed:
                raise RuntimeError("鼠标正由另一个 AI 会话控制")
            self.owner = owner
            _armed.add(owner)

    def abandon(self) -> str | None:
        with self._lock:
            owner = self.owner
            if owner:
                self._revoked = owner
                _armed.discard(owner)
                self.owner = self._original = self._last = None
            return owner

    def finish(self, api: Any, owner: str) -> None:
        with self._lock:
            if self.owner != owner:
                return
            origin, last = self._original, self._last
            _armed.discard(owner)
            self.owner = self._original = self._last = None
            if api and origin and last and position(api) == last:
                win32_input.restore_cursor(api, origin)

    def move(self, api: Any, hwnd: int, target: tuple[int, int], cancel: threading.Event) -> None:
        start = position(api)
        with self._lock:
            token = self.owner
            if token is None or cancel.is_set():
                raise ActionCancelledError("鼠标操作已取消")
            if self._original is None:
                self._original = start
        if start is None:
            raise RuntimeError("无法读取鼠标位置")
        # Short smoothstep approach, cancellable between samples. Never inject a button here.
        steps = min(10, 1 + max(abs(a - b) for a, b in zip(start, target, strict=True)) // 50)
        for i in range(1, steps + 1):
            if cancel.wait(0.008) or self.owner != token or not win32_input.is_foreground(api, hwnd):
                raise ActionCancelledError("鼠标操作已取消或目标不在前台")
            t = i / steps
            weight = t * t * (3 - 2 * t)
            point = (round(start[0] + (target[0] - start[0]) * weight),
                     round(start[1] + (target[1] - start[1]) * weight))
            win32_input.send_global(api, MOUSEEVENTF_MOVE, point)
            self._last = point

    def remember_landing(self, api: Any) -> None:
        # Record only after the caller has verified the actual landing point.
        self._last = position(api)
