"""Windows keyboard holds for a single interactive agent. Caller serializes updates and release."""

from __future__ import annotations

import threading
from collections.abc import Callable, Iterable
from typing import Any

from ..core.action_exec import ActionCancelledError
from . import win32_input


class WindowsHeldKeys:
    def __init__(self, controller: Any, resolve: Callable[[str], int | None]) -> None:
        self.controller = controller
        self.resolve = resolve
        self._keys: dict[int, str] = {}
        self._api: Any = None
        self._hwnd = 0
        self._previous = 0
        self._background = False

    def focused(self) -> bool:
        return self._background or bool(self._hwnd and self.controller._is_foreground(self._api, self._hwnd))

    def check_overlap(self, codes: Iterable[int]) -> None:
        if any(code in self._keys for code in codes):
            raise ValueError("按键已持续按住，请先松开该键")

    def _send(self, vk: int, up: bool) -> None:
        if self._background:
            self.controller._refresh_target(self._api)
            self.controller._post_key_message(self._api, vk, up=up)
        else:
            self.controller._send_key_global(self._api, vk, up=up)

    def _lift_except(self, desired: dict[int, str]) -> None:
        errors = []
        for vk in reversed(tuple(self._keys)):
            if vk in desired:
                continue
            try:
                self._send(vk, True)
                del self._keys[vk]
            except Exception as error:
                errors.append(error)
        if errors:
            raise RuntimeError(f"持续按键释放失败：{errors[0]}")

    def abandon_focus(self) -> None:
        self._previous = 0

    def release(self, *, restore: bool = True) -> None:
        self._lift_except({})
        previous, self._previous = self._previous, 0
        if restore and previous and self.focused():
            win32_input.restore_previous_focus(self._api, previous, self._hwnd)
        self._hwnd = 0

    def update(self, api: Any, op: str, keys: list[str], cancel: threading.Event) -> list[str]:
        target = {} if op == "set" else self._keys.copy()
        for name in keys:
            vk = self.resolve(name)
            if vk is None or vk in (0x5B, 0x5C):
                raise ValueError(f"不支持持续按住的键：{name}")
            if op == "up":
                target.pop(vk, None)
            else:
                target[vk] = name.strip().lower()
        if len(target) > 8:
            raise ValueError("最多同时持续按住 8 个键")
        if not target:
            self.release()
            return []

        window = self.controller._refresh_target(api)
        if not self._keys:
            self._api = api
            self._hwnd = window.hwnd
            self._background = self.controller.post in ("sync", "message")
            if not self._background:
                if self.controller.post == "hybrid":
                    self._previous = int(api.user32.GetForegroundWindow() or 0)
                self.controller._ensure_foreground(api)
        if not self.focused():
            raise RuntimeError("目标窗口已失去焦点，已停止持续按键")
        self._lift_except(target)
        for vk, name in target.items():
            if vk in self._keys:
                continue
            if cancel.is_set() or not self.focused():
                raise ActionCancelledError("持续按键已取消")
            self._send(vk, False)
            self._keys[vk] = name
        return list(self._keys.values())
