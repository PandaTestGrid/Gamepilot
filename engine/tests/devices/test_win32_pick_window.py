"""`window.pick`：在屏幕上点一个窗口后返回窗口信息（Windows）。"""

from __future__ import annotations

import ctypes
import time
from types import SimpleNamespace
from typing import Any

import pytest

from gamepilot.devices import win32_api


class FakeUser32:
    """第一次轮询未按下、第二次按下（模拟用户点了一下左键）。"""

    def __init__(self) -> None:
        self.polls = 0

    def GetAsyncKeyState(self, _vk: int) -> int:  # noqa: N802
        self.polls += 1
        return -32768 if self.polls >= 2 else 0

    def GetCursorPos(self, ref: Any) -> int:  # noqa: N802
        point = ctypes.cast(ref, ctypes.POINTER(win32_api._POINT)).contents
        point.x = 120
        point.y = 240
        return 1

    def WindowFromPoint(self, _point: Any) -> int:  # noqa: N802
        return 777

    def GetAncestor(self, _hwnd: int, _flags: int) -> int:  # noqa: N802
        return 777


class FakeApi:
    def __init__(self) -> None:
        self.user32 = FakeUser32()


def test_pick_window_returns_clicked_window(monkeypatch: pytest.MonkeyPatch) -> None:
    info = SimpleNamespace(
        left=0,
        top=0,
        width=800,
        height=720,
        process="Game.exe",
        to_dict=lambda: {
            "handle": 777,
            "deviceId": "windows:777",
            "uri": "Windows:///?hwnd=777",
            "process": "Game.exe",
            "width": 800,
        },
    )
    monkeypatch.setattr(win32_api, "_window_info", lambda _hwnd, _api: info)
    monkeypatch.setattr(win32_api, "_exclude_process", lambda _process: False)
    monkeypatch.setattr(time, "sleep", lambda _seconds: None)

    result = win32_api.pick_window(timeout=1.0, api=FakeApi())

    assert result is not None
    assert result["deviceId"] == "windows:777"


def test_pick_window_times_out(monkeypatch: pytest.MonkeyPatch) -> None:
    api = FakeApi()
    api.user32.GetAsyncKeyState = lambda _vk: 0  # type: ignore[method-assign]
    monkeypatch.setattr(win32_api, "_window_info", lambda _hwnd, _api: None)
    monkeypatch.setattr(time, "sleep", lambda _seconds: None)

    assert win32_api.pick_window(timeout=0.01, api=api) is None


