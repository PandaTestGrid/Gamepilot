"""PC 窗口设备的目标身份校验：句柄复用 / 进程重启后不能继续投输入。"""

from __future__ import annotations

import ctypes
from ctypes import wintypes
from typing import Any

import pytest

from gamepilot.devices import macos, win32_api, windows
from gamepilot.devices.macos import MacWindow, MacWindowController
from gamepilot.devices.windows import WindowsWindowController, WinWindow


def make_win_window(**patch: Any) -> WinWindow:
    base: dict[str, Any] = {
        "hwnd": 123,
        "pid": 100,
        "process": "Game.exe",
        "title": "游戏",
        "class_name": "UnityWndClass",
        "left": 0,
        "top": 0,
        "width": 800,
        "height": 600,
        "client_left": 0,
        "client_top": 0,
        "client_width": 800,
        "client_height": 600,
    }
    base.update(patch)
    return WinWindow(**base)


def make_controller(target: WinWindow, *, start_time: int | None = 555) -> WindowsWindowController:
    controller = WindowsWindowController(hwnd=target.hwnd)
    controller._target = target
    controller._target_pid = target.pid
    controller._target_start_time = start_time
    return controller


class FakeUser32:
    def __init__(self, pids: dict[int, int], *, focus: int = 0, caret: int = 0, active: int = 0) -> None:
        self.pids = pids
        self.focus = focus
        self.caret = caret
        self.active = active

    def IsWindow(self, hwnd: int) -> int:  # noqa: N802
        return int(hwnd in self.pids)

    def GetWindowThreadProcessId(self, hwnd: int, out: Any) -> int:  # noqa: N802
        if out is not None:
            pid = ctypes.cast(out, ctypes.POINTER(wintypes.DWORD)).contents
            pid.value = self.pids.get(hwnd, 0)
        return 42

    def GetGUIThreadInfo(self, _thread: int, ref: Any) -> int:  # noqa: N802
        info = ctypes.cast(ref, ctypes.POINTER(win32_api._GUITHREADINFO)).contents
        info.hwndFocus = self.focus
        info.hwndCaret = self.caret
        info.hwndActive = self.active
        return 1


class FakeApi:
    def __init__(self, pids: dict[int, int], **focus: int) -> None:
        self.user32 = FakeUser32(pids, **focus)


def test_windows_rejects_handle_reused_by_other_process(monkeypatch: pytest.MonkeyPatch) -> None:
    controller = make_controller(make_win_window())
    monkeypatch.setattr(windows, "_window_info", lambda _hwnd, _api: make_win_window(pid=200))
    monkeypatch.setattr(windows, "process_start_time", lambda _api, _pid: 555)

    with pytest.raises(RuntimeError, match="复用"):
        controller._refresh_target(object())


def test_windows_rejects_restarted_process(monkeypatch: pytest.MonkeyPatch) -> None:
    controller = make_controller(make_win_window())
    monkeypatch.setattr(windows, "_window_info", lambda _hwnd, _api: make_win_window(pid=100))
    monkeypatch.setattr(windows, "process_start_time", lambda _api, _pid: 999)

    with pytest.raises(RuntimeError, match="重启"):
        controller._refresh_target(object())


def test_windows_accepts_same_identity_and_refreshes_geometry(monkeypatch: pytest.MonkeyPatch) -> None:
    controller = make_controller(make_win_window())
    fresh = make_win_window(client_width=1000, client_height=700)
    monkeypatch.setattr(windows, "_window_info", lambda _hwnd, _api: fresh)
    monkeypatch.setattr(windows, "process_start_time", lambda _api, _pid: 555)

    assert controller._refresh_target(object()) is fresh
    assert controller._target is fresh
    assert controller._target.client_size == (1000, 700)


def test_windows_press_refreshes_target_before_sending(monkeypatch: pytest.MonkeyPatch) -> None:
    controller = make_controller(make_win_window())
    monkeypatch.setattr(windows, "_api", lambda: object())
    monkeypatch.setattr(windows, "_window_info", lambda _hwnd, _api: make_win_window(pid=200))
    monkeypatch.setattr(windows, "process_start_time", lambda _api, _pid: 555)
    monkeypatch.setattr(
        windows.win32_input,
        "post_key_message",
        lambda *_args, **_kwargs: pytest.fail("身份校验失败后不应该再投按键"),
    )

    with pytest.raises(RuntimeError, match="复用"):
        controller.press("enter")


def test_windows_message_mode_keys_go_to_focused_control(monkeypatch: pytest.MonkeyPatch) -> None:
    controller = make_controller(make_win_window(hwnd=10), start_time=None)
    controller.post = "message"
    api = FakeApi({10: 100, 11: 100}, focus=11)
    monkeypatch.setattr(windows, "_api", lambda: api)
    monkeypatch.setattr(windows, "_window_info", lambda _hwnd, _api: make_win_window(hwnd=10))
    monkeypatch.setattr(windows, "process_start_time", lambda _api, _pid: 555)
    monkeypatch.setattr(windows.time, "sleep", lambda _seconds: None)
    calls: list[tuple[int, int, bool, str]] = []

    def fake_post_key(_api: Any, hwnd: int, vk: int, up: bool, *, post: str) -> None:
        calls.append((hwnd, vk, up, post))

    monkeypatch.setattr(windows.win32_input, "post_key_message", fake_post_key)

    controller.press("enter")

    assert calls == [(11, 0x0D, False, "message"), (11, 0x0D, True, "message")]


def test_windows_press_supports_modifier_chords(monkeypatch: pytest.MonkeyPatch) -> None:
    controller = make_controller(make_win_window(hwnd=10), start_time=None)
    controller.post = "message"
    api = FakeApi({10: 100, 11: 100}, focus=11)
    monkeypatch.setattr(windows, "_api", lambda: api)
    monkeypatch.setattr(windows, "_window_info", lambda _hwnd, _api: make_win_window(hwnd=10))
    monkeypatch.setattr(windows, "process_start_time", lambda _api, _pid: 555)
    monkeypatch.setattr(windows.time, "sleep", lambda _seconds: None)
    calls: list[tuple[int, bool]] = []
    monkeypatch.setattr(
        windows.win32_input,
        "post_key_message",
        lambda _api, _hwnd, vk, up, *, post: calls.append((vk, up)),
    )

    controller.press("Ctrl+Shift+N")

    assert calls == [
        (0x11, False),
        (0x10, False),
        (0x4E, False),
        (0x4E, True),
        (0x10, True),
        (0x11, True),
    ]


def test_windows_win_shortcut_uses_system_input(monkeypatch: pytest.MonkeyPatch) -> None:
    controller = make_controller(make_win_window(hwnd=10), start_time=None)
    controller.post = "message"
    api = FakeApi({10: 100, 11: 100}, focus=11)
    monkeypatch.setattr(windows, "_api", lambda: api)
    monkeypatch.setattr(windows, "_window_info", lambda _hwnd, _api: make_win_window(hwnd=10))
    monkeypatch.setattr(windows, "process_start_time", lambda _api, _pid: 555)
    monkeypatch.setattr(windows.time, "sleep", lambda _seconds: None)
    calls: list[tuple[int, bool]] = []
    monkeypatch.setattr(controller, "_send_key_global", lambda _api, vk, up: calls.append((vk, up)))
    monkeypatch.setattr(controller, "_post_key_message", lambda *_args, **_kwargs: pytest.fail("Win shortcuts must use SendInput"))

    controller.press("Win+E")

    assert calls == [(0x5B, False), (0x45, False), (0x45, True), (0x5B, True)]


def test_windows_generic_keyboard_sends_down_up_events(monkeypatch: pytest.MonkeyPatch) -> None:
    controller = make_controller(make_win_window(hwnd=10), start_time=None)
    controller.post = "global"
    api = FakeApi({10: 100, 11: 100}, focus=11)
    monkeypatch.setattr(windows, "_api", lambda: api)
    monkeypatch.setattr(windows, "_window_info", lambda _hwnd, _api: make_win_window(hwnd=10))
    monkeypatch.setattr(windows, "process_start_time", lambda _api, _pid: 555)
    monkeypatch.setattr(windows.time, "sleep", lambda _seconds: None)
    monkeypatch.setattr(controller, "_ensure_foreground", lambda _api: None)
    calls: list[tuple[int, bool]] = []
    monkeypatch.setattr(controller, "_send_key_global", lambda _api, vk, up: calls.append((vk, up)))

    controller.keyboard(
        [
            {"atMs": 0, "phase": "down", "key": "Control"},
            {"atMs": 0, "phase": "down", "key": "Shift"},
            {"atMs": 0, "phase": "down", "key": "KeyN"},
            {"atMs": 10, "phase": "up", "key": "KeyN"},
            {"atMs": 10, "phase": "up", "key": "Shift"},
            {"atMs": 10, "phase": "up", "key": "Control"},
        ]
    )

    assert calls == [
        (0x11, False),
        (0x10, False),
        (0x4E, False),
        (0x4E, True),
        (0x10, True),
        (0x11, True),
    ]


def test_windows_generic_win_events_use_system_input_without_focus_restore(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    controller = make_controller(make_win_window(hwnd=10), start_time=None)
    controller.post = "hybrid"
    api = FakeApi({10: 100, 11: 100}, focus=11)
    monkeypatch.setattr(windows, "_api", lambda: api)
    monkeypatch.setattr(windows, "_window_info", lambda _hwnd, _api: make_win_window(hwnd=10))
    monkeypatch.setattr(windows, "process_start_time", lambda _api, _pid: 555)
    monkeypatch.setattr(windows.time, "sleep", lambda _seconds: None)
    monkeypatch.setattr(controller, "_ensure_foreground", lambda _api: pytest.fail("Win chord must stay system-global"))
    monkeypatch.setattr(controller, "_restore_previous_focus", lambda _api: pytest.fail("Win chord keeps new foreground window"))
    calls: list[tuple[int, bool]] = []
    monkeypatch.setattr(controller, "_send_key_global", lambda _api, vk, up: calls.append((vk, up)))

    controller.keyboard(
        [
            {"atMs": 0, "phase": "down", "key": "Win"},
            {"atMs": 20, "phase": "down", "key": "KeyE"},
            {"atMs": 40, "phase": "up", "key": "KeyE"},
            {"atMs": 60, "phase": "up", "key": "Win"},
        ]
    )

    assert calls == [(0x5B, False), (0x45, False), (0x45, True), (0x5B, True)]


def test_windows_right_click_uses_right_button_down_and_up(monkeypatch: pytest.MonkeyPatch) -> None:
    controller = make_controller(make_win_window())
    monkeypatch.setattr(controller, "semantic_click", lambda *_args: pytest.fail("right click must not use UIA left click"))
    monkeypatch.setattr(windows.time, "sleep", lambda _seconds: None)
    calls: list[tuple[str, float, float, str]] = []
    monkeypatch.setattr(
        controller,
        "touch",
        lambda phase, x, y, *, button="left": calls.append((phase, x, y, button)),
    )

    controller.click(0.25, 0.75, button="right")

    assert calls == [("down", 0.25, 0.75, "right"), ("up", 0.25, 0.75, "right")]


def test_windows_screen_point_maps_client_coordinates_to_desktop(monkeypatch: pytest.MonkeyPatch) -> None:
    controller = make_controller(make_win_window(hwnd=10), start_time=None)
    api = FakeApi({10: 100, 11: 100}, focus=11)
    target = make_win_window(hwnd=10, client_left=120, client_top=80, client_width=800, client_height=600)
    monkeypatch.setattr(windows, "_api", lambda: api)
    monkeypatch.setattr(windows, "_window_info", lambda _hwnd, _api: target)
    monkeypatch.setattr(windows, "process_start_time", lambda _api, _pid: 555)

    assert controller.screen_point(0.25, 0.5) == {"x": 320, "y": 380}


def test_focus_window_prefers_focus_then_caret_then_root() -> None:
    pid = 100
    api = FakeApi({10: pid, 11: 200, 12: pid, 13: pid}, focus=11, caret=12, active=13)

    assert win32_api.focus_window(api, 10, pid=pid) == 12

    api.user32.focus = 11
    api.user32.caret = 14
    api.user32.active = 13
    api.user32.pids[14] = 300
    assert win32_api.focus_window(api, 10, pid=pid) == 13

    api.user32.active = 0
    assert win32_api.focus_window(api, 10, pid=pid) == 10


def make_mac_window(**patch: Any) -> MacWindow:
    base: dict[str, Any] = {
        "handle": 55,
        "pid": 300,
        "app": "Editor",
        "title": "文档",
        "left": 10.0,
        "top": 20.0,
        "width": 800.0,
        "height": 600.0,
    }
    base.update(patch)
    return MacWindow(**base)


def make_mac_controller(target: MacWindow, *, started_at: float | None = 1000.0) -> MacWindowController:
    controller = MacWindowController(window=str(target.handle))
    controller._target = target
    controller._target_pid = target.pid
    controller._target_started_at = started_at
    return controller


def test_macos_rejects_handle_reused_by_other_process(monkeypatch: pytest.MonkeyPatch) -> None:
    controller = make_mac_controller(make_mac_window())
    monkeypatch.setattr(macos, "_find_window", lambda _handle: make_mac_window(pid=999))
    monkeypatch.setattr(macos, "_process_started_at", lambda _pid: 1000.0)

    with pytest.raises(RuntimeError, match="复用"):
        controller._refresh_geometry()


def test_macos_rejects_restarted_process(monkeypatch: pytest.MonkeyPatch) -> None:
    controller = make_mac_controller(make_mac_window())
    monkeypatch.setattr(macos, "_find_window", lambda _handle: make_mac_window())
    monkeypatch.setattr(macos, "_process_started_at", lambda _pid: 2000.0)

    with pytest.raises(RuntimeError, match="重启"):
        controller._refresh_geometry()


def test_macos_rejects_closed_window(monkeypatch: pytest.MonkeyPatch) -> None:
    controller = make_mac_controller(make_mac_window())
    monkeypatch.setattr(macos, "_find_window", lambda _handle: None)
    monkeypatch.setattr(macos, "_quartz", lambda: object())

    with pytest.raises(RuntimeError, match="已关闭"):
        controller.press("enter")


def test_macos_refreshes_geometry_and_keeps_identity(monkeypatch: pytest.MonkeyPatch) -> None:
    controller = make_mac_controller(make_mac_window())
    fresh = make_mac_window(left=50.0, top=60.0, width=900.0, height=700.0)
    monkeypatch.setattr(macos, "_find_window", lambda _handle: fresh)
    monkeypatch.setattr(macos, "_process_started_at", lambda _pid: 1000.0)

    controller._refresh_geometry()

    assert controller._target is fresh
    assert controller._target.bounds == (50.0, 60.0, 900.0, 700.0)
