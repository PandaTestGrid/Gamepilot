"""Run AI-owner actions on a real Windows controller with an isolated Win32 boundary."""

# ruff: noqa: N802  -- fake user32 methods mirror the Win32 exports.

from __future__ import annotations

import ctypes
import threading
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest

from gamepilot.core.action_exec import ActionCancelledError
from gamepilot.core.agent_queue import AgentTaskQueue
from gamepilot.devices import win32_api, windows
from gamepilot.project import Project
from gamepilot.sessions.device import DeviceSession

from .test_windows_uia_controller import make_controller, make_window

AGENT = "agent:00000000-0000-4000-8000-000000000021"


class Win32Calls:
    """Observe the exact transport without touching the desktop or injecting real input."""

    def __init__(self) -> None:
        self.focus = 30
        self.position = (11, 17)
        self.cursor_locked = False
        self.mouse: list[int] = []
        self.keys: list[tuple[int, int, int]] = []
        self.messages: list[tuple[str, int]] = []
        self.cursor_restores: list[tuple[int, int]] = []

    def SendInput(self, count: int, ptr: Any, size: int) -> int:
        assert count == 1 and size == ctypes.sizeof(win32_api._INPUT)
        entry = ctypes.cast(ptr, ctypes.POINTER(win32_api._INPUT)).contents
        if entry.type == win32_api.INPUT_MOUSE:
            self.mouse.append(entry.union.mi.dwFlags & 0xFF)
            if not self.cursor_locked and self.mouse[-1] == windows.MOUSEEVENTF_MOVE:
                self.position = (round(entry.union.mi.dx * 1023 / 65535), round(entry.union.mi.dy * 1023 / 65535))
        else:
            key = entry.union.ki
            self.keys.append((key.wVk, key.wScan, key.dwFlags))
        return 1

    def GetForegroundWindow(self) -> int:
        return self.focus

    def IsWindow(self, hwnd: int) -> bool:
        return hwnd in (10, 30)

    def SetForegroundWindow(self, hwnd: int) -> bool:
        self.focus = hwnd
        return True

    def SwitchToThisWindow(self, hwnd: int, _alt: bool) -> None:
        self.focus = hwnd

    def IsIconic(self, _hwnd: int) -> bool:
        return False

    def GetCursorPos(self, ptr: Any) -> bool:
        point = ctypes.cast(ptr, ctypes.POINTER(win32_api._POINT)).contents
        point.x, point.y = self.position
        return True

    def SetCursorPos(self, x: int, y: int) -> None:
        self.position = (x, y)
        self.cursor_restores.append((x, y))

    def GetSystemMetrics(self, index: int) -> int:
        return 1024 if index in (win32_api.SM_CXVIRTUALSCREEN, win32_api.SM_CYVIRTUALSCREEN) else 0

    def MapVirtualKeyW(self, key: int, _mode: int) -> int:
        return key

    def SendMessageTimeoutW(self, hwnd: int, message: int, *_args: Any) -> int:
        assert hwnd == 10
        self.messages.append(("sync", message))
        return 1

    def PostMessageW(self, hwnd: int, message: int, *_args: Any) -> int:
        assert hwnd == 10
        self.messages.append(("message", message))
        return 1


@pytest.fixture
def calls(monkeypatch: pytest.MonkeyPatch) -> Win32Calls:
    calls = Win32Calls()
    monkeypatch.setattr(windows, "_api", lambda: SimpleNamespace(user32=calls))
    monkeypatch.setattr(windows, "_window_info", lambda *_: make_window())
    monkeypatch.setattr(windows, "focus_window", lambda *_a, **_kw: 10)
    monkeypatch.setattr(windows.win32_input, "_deepest_child", lambda _api, hwnd, x, y: (hwnd, x, y))
    return calls


def _session(tmp_path: Path, post: str, strategy: str = "classic") -> DeviceSession:
    controller = make_controller(strategy=strategy, post=post)
    session = DeviceSession(
        "windows:10", controller, Project(root=str(tmp_path)).ensure(), lambda *_args: None
    )
    session.acquire_agent_input(AGENT)
    return session


POINTER = "agent:00000000-0000-4000-8000-000000000022"


def test_delegated_batch_obeys_parent_cancellation(tmp_path: Path, calls: Win32Calls) -> None:
    session = _session(tmp_path, "global")
    stepped = threading.Event()
    stopped = threading.Event()

    def notify(event: dict[str, Any]) -> None:
        if event["kind"] == "step":
            stepped.set()
        if event["kind"] == "cancelled":
            stopped.set()

    queue = AgentTaskQueue(notify)
    try:
        queue.submit(
            device_id=session.device_id, session=session, owner=AGENT,
            cancel_event=session.active_agent_event(AGENT),
            actions=[{"type": "tap", "x": 0.3, "y": 0.5}, {"type": "wait", "ms": 5000}, {"type": "key", "key": "w"}],
        )
        assert stepped.wait(1)
        session.cancel_agent_input(AGENT)
        assert stopped.wait(1)
        assert not calls.keys
        assert calls.mouse.count(windows.MOUSEEVENTF_LEFTDOWN) == 1
    finally:
        session.stop()


def test_scroll_message_mode_posts_wheel_without_global_input(tmp_path: Path, calls: Win32Calls) -> None:
    session = _session(tmp_path, "message")
    try:
        session.scroll(0.5, 0.5, 0, 2, AGENT)
        assert ("message", win32_api.WM_MOUSEWHEEL) in calls.messages
        assert not calls.mouse
    finally:
        session.stop()


@pytest.mark.parametrize("post", ["global", "hybrid"])
def test_held_keys_change_only_changed_keys_and_release_focus(tmp_path: Path, calls: Win32Calls, post: str) -> None:
    session = _session(tmp_path, post)
    try:
        assert session.held_keys(AGENT, "down", ["w"]) == ["w"]
        assert calls.focus == 10
        assert session.held_keys(AGENT, "down", ["W"]) == ["w"]
        assert session.held_keys(AGENT, "down", ["a"]) == ["w", "a"]
        session.press("space", AGENT)
        assert calls.focus == 10
        assert session.held_keys(AGENT, "set", ["w", "shift"]) == ["w", "shift"]
        assert session.held_keys(AGENT, "up", ["shift"]) == ["w"]
        assert session.held_keys(AGENT, "heartbeat", []) == []
        session.release_agent_input(AGENT)
        assert calls.focus == (30 if post == "hybrid" else 10)
        up = win32_api.KEYEVENTF_KEYUP
        assert [(key, flags) for key, _, flags in calls.keys] == [
            (87, 0), (65, 0), (32, 0), (32, up), (65, up), (16, 0), (16, up), (87, up),
        ]
        with pytest.raises(RuntimeError):
            session.held_keys(AGENT, "down", ["s"])
    finally:
        session.stop()


@pytest.mark.parametrize("reason", ["focus", "expired", "manual", "disconnect", "cancel"])
def test_held_keys_safety_release(
    tmp_path: Path, calls: Win32Calls, reason: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    from gamepilot.sessions import held_keys

    if reason == "expired":
        monkeypatch.setattr(held_keys, "HEARTBEAT_TIMEOUT", 0.04)
    session = _session(tmp_path, "hybrid")
    try:
        session.acquire_agent_input(AGENT, POINTER)
        session.held_keys(AGENT, "set", ["w", "a"])
        if reason == "focus":
            calls.focus = 44
        elif reason == "manual":
            session.take_over_pointer()
        elif reason == "disconnect":
            session.stop()
        elif reason == "cancel":
            session.cancel_agent_input(AGENT)
        for _ in range(100):
            if len(calls.keys) >= 4:
                break
            threading.Event().wait(0.01)
        up = win32_api.KEYEVENTF_KEYUP
        assert [(key, flags) for key, _, flags in calls.keys] == [(87, 0), (65, 0), (65, up), (87, up)]
        if reason == "focus":
            assert calls.focus == 44
    finally:
        session.stop()


def test_pointer_session_restores_once_across_tools(tmp_path: Path, calls: Win32Calls) -> None:
    session = _session(tmp_path, "global")
    try:
        session.acquire_agent_input(AGENT, POINTER)
        session.tap(0.8, 0.6, AGENT)
        session.release_agent_input(AGENT)
        assert calls.mouse.count(windows.MOUSEEVENTF_MOVE) > 1
        assert calls.position == (659, 389) and not calls.cursor_restores
        session.acquire_agent_input(AGENT, POINTER)
        session.tap(0.2, 0.4, AGENT, "right")
        session.release_agent_input(AGENT)
        session.end_agent_pointer(AGENT)
        assert calls.position == (180, 270) and not calls.cursor_restores
        session.end_agent_pointer(POINTER)
        session.end_agent_pointer(POINTER)
        assert calls.cursor_restores == [(11, 17)]
    finally:
        session.stop()


def test_pointer_takeover_between_tools_does_not_pull_mouse_back(tmp_path: Path, calls: Win32Calls) -> None:
    session = _session(tmp_path, "global")
    try:
        session.acquire_agent_input(AGENT, POINTER)
        session.tap(0.2, 0.3, AGENT)
        session.release_agent_input(AGENT)
        calls.position = (400, 440)
        session.take_over_pointer()
        session.end_agent_pointer(POINTER)
        assert calls.position == (400, 440) and not calls.cursor_restores
        with pytest.raises(RuntimeError, match="已接管"):
            session.acquire_agent_input(AGENT, POINTER)
    finally:
        session.stop()


def test_cancel_agent_wakes_long_key_hold(tmp_path: Path, calls: Win32Calls) -> None:
    session = _session(tmp_path, "global")
    started = threading.Event()
    original = calls.SendInput

    def send(*args: Any) -> int:
        result = original(*args)
        if calls.keys:
            started.set()
        return result

    calls.SendInput = send  # type: ignore[method-assign]
    try:
        events = [{"key": "w", "phase": "down", "atMs": 0}, {"key": "w", "phase": "up", "atMs": 5000}]
        with ThreadPoolExecutor(max_workers=1) as pool:
            run = pool.submit(session.keyboard, events, AGENT)
            assert started.wait(1)
            session.cancel_agent_input(AGENT)
            with pytest.raises(ActionCancelledError):
                run.result(timeout=1)
            session.release_agent_input(AGENT)
            assert calls.keys[-1][2] == win32_api.KEYEVENTF_KEYUP
    finally:
        session.stop()


@pytest.mark.parametrize("button", ["left", "right"])
def test_locked_cursor_does_not_click_wrong_point(tmp_path: Path, calls: Win32Calls, button: str) -> None:
    session = _session(tmp_path, "global")
    calls.cursor_locked = True
    try:
        with pytest.raises(RuntimeError, match="鼠标未到达目标"):
            session.tap(0.3, 0.5, AGENT, button)
        assert calls.mouse == [windows.MOUSEEVENTF_MOVE]
        assert calls.cursor_restores == [(11, 17)]
    finally:
        session.stop()


@pytest.mark.parametrize("post", ["global", "sync", "message"])
def test_ai_follows_connected_window_mode(tmp_path: Path, calls: Win32Calls, post: str) -> None:
    session = _session(tmp_path, post)
    try:
        session.tap(0.3, 0.5, AGENT)
        session.swipe(0.1, 0.3, 0.4, 0.5, 0.05, AGENT)
        session.touch("down", 0.3, 0.3, AGENT)
        session.touch("move", 0.4, 0.5, AGENT)
        session.touch("up", 0.4, 0.5, AGENT)
        session.press("w", AGENT)
        session.text("中", AGENT)
        session.release_agent_input(AGENT)
    finally:
        session.stop()

    if post == "global":
        assert calls.focus == 10
        assert calls.messages == []
        assert calls.mouse.count(windows.MOUSEEVENTF_LEFTDOWN) == 3
        assert calls.mouse.count(windows.MOUSEEVENTF_LEFTUP) == 3
        assert calls.mouse.count(windows.MOUSEEVENTF_MOVE) > 3
        assert calls.cursor_restores == [(11, 17)] * 3
        up, unicode = win32_api.KEYEVENTF_KEYUP, win32_api.KEYEVENTF_UNICODE
        assert calls.keys == [
            (ord("W"), ord("W"), 0), (ord("W"), ord("W"), up),
            (0, ord("中"), unicode), (0, ord("中"), unicode | up),
        ]
    else:
        assert calls.focus == 30
        assert not (calls.mouse or calls.keys or calls.cursor_restores)
        assert {transport for transport, _ in calls.messages} == {post}
        assert calls.messages.count((post, windows.WM_LBUTTONDOWN)) == 3
        assert calls.messages.count((post, windows.WM_LBUTTONUP)) == 3
        assert [msg for _, msg in calls.messages[-3:]] == [
            win32_api.WM_KEYDOWN, win32_api.WM_KEYUP, windows.WM_CHAR
        ]


@pytest.mark.parametrize("handled", [True, False])
def test_desktop_click_and_text_prefer_uia(
    tmp_path: Path, calls: Win32Calls, monkeypatch: pytest.MonkeyPatch, handled: bool
) -> None:
    uia = []
    monkeypatch.setattr(
        windows.win32_uia, "click_point", lambda *a, **kw: uia.append("click") or handled
    )
    monkeypatch.setattr(
        windows.win32_uia, "type_text", lambda *a, **kw: uia.append("text") or handled
    )
    session = _session(tmp_path, "sync", "uia")
    try:
        session.tap(0.2, 0.3, AGENT)
        session.text("A", AGENT)
    finally:
        session.stop()
    assert uia == ["click", "text"]
    # UIA 未命中走 hybrid；临时激活并在完成后还原真实指针及焦点。
    assert calls.focus == 30 and not calls.messages
    assert calls.cursor_restores == ([] if handled else [(11, 17)])
    assert calls.mouse == ([] if handled else [
        windows.MOUSEEVENTF_MOVE, windows.MOUSEEVENTF_LEFTDOWN, windows.MOUSEEVENTF_LEFTUP
    ])
    unicode = win32_api.KEYEVENTF_UNICODE
    assert calls.keys == ([] if handled else [
        (0, ord("A"), unicode), (0, ord("A"), unicode | win32_api.KEYEVENTF_KEYUP)
    ])


def test_release_can_lift_held_real_button_even_after_target_closes(
    tmp_path: Path, calls: Win32Calls, monkeypatch: pytest.MonkeyPatch
) -> None:
    session = _session(tmp_path, "global")
    try:
        session.touch("down", 0.3, 0.5, AGENT)
        monkeypatch.setattr(windows, "_window_info", lambda *_: None)
        session.release_agent_input(AGENT)
        session.release_agent_input(AGENT)
    finally:
        session.stop()
    assert calls.mouse == [windows.MOUSEEVENTF_MOVE, windows.MOUSEEVENTF_LEFTDOWN, windows.MOUSEEVENTF_LEFTUP]
    assert calls.cursor_restores == [(11, 17)]


def test_cannot_activate_does_not_send_an_orphan_up(tmp_path: Path, calls: Win32Calls) -> None:
    session = _session(tmp_path, "global")
    session.controller.activate = False
    try:
        with pytest.raises(RuntimeError, match="前台"):
            session.tap(0.5, 0.5, AGENT)
        with pytest.raises(RuntimeError, match="前台"):
            session.press("w", AGENT)
    finally:
        session.stop()
    assert not (calls.mouse or calls.keys or calls.cursor_restores or calls.messages)


def test_manual_input_interrupts_inflight_global_swipe_and_releases_first(
    tmp_path: Path, calls: Win32Calls, monkeypatch: pytest.MonkeyPatch
) -> None:
    session = _session(tmp_path, "global")
    pressed = threading.Event()
    send = calls.SendInput

    def notify_pressed(count: int, ptr: Any, size: int) -> int:
        result = send(count, ptr, size)
        if windows.MOUSEEVENTF_LEFTDOWN in calls.mouse:
            pressed.set()
        return result

    monkeypatch.setattr(calls, "SendInput", notify_pressed)
    try:
        with ThreadPoolExecutor(max_workers=1) as worker:
            drag = worker.submit(session.swipe, 0.1, 0.1, 0.8, 0.8, 3.0, AGENT)
            assert pressed.wait(1.0)
            session.tap(0.5, 0.6)
            with pytest.raises(ActionCancelledError):
                drag.result(timeout=1.0)
        down, up = windows.MOUSEEVENTF_LEFTDOWN, windows.MOUSEEVENTF_LEFTUP
        assert [flag for flag in calls.mouse if flag != windows.MOUSEEVENTF_MOVE] == [down, up, down, up]
        assert calls.cursor_restores == [(11, 17), (11, 17)]
        assert not calls.messages
    finally:
        session.stop()
