"""验证 Windows 急停只挂键盘钩子，由消息唤醒，并可卸载。"""

from __future__ import annotations

import ctypes
import queue
import threading
from types import SimpleNamespace
from unittest.mock import Mock

import pytest

from gamepilot.core.user_input import INPUT_EVENT_TAG, UserInputEvent
from gamepilot.devices import win32_input_tap


class FakeWin32:
    def __init__(self) -> None:
        self.messages: queue.Queue[int] = queue.Queue()
        self.waiting_for_messages = threading.Event()
        self.unhooked = threading.Event()
        self.user32 = SimpleNamespace(
            SetWindowsHookExW=Mock(return_value=101),
            CallNextHookEx=Mock(return_value=7),
            UnhookWindowsHookEx=Mock(side_effect=self.unhook),
            PeekMessageW=Mock(return_value=0),
            GetMessageW=Mock(side_effect=self.get_message),
            PostThreadMessageW=Mock(side_effect=self.post_message),
            TranslateMessage=Mock(),
            DispatchMessageW=Mock(),
        )
        self.kernel32 = SimpleNamespace(
            GetModuleHandleW=Mock(return_value=201),
            GetCurrentThreadId=Mock(return_value=301),
        )

    def get_message(self, *_args: object) -> int:
        self.waiting_for_messages.set()
        return self.messages.get(timeout=3)

    def post_message(self, *_args: object) -> bool:
        self.messages.put(0)
        return True

    def unhook(self, _hook: int) -> bool:
        self.unhooked.set()
        return True


@pytest.fixture
def win32(monkeypatch: pytest.MonkeyPatch) -> FakeWin32:
    fake = FakeWin32()
    monkeypatch.setattr(win32_input_tap, "sys", SimpleNamespace(platform="win32"))
    monkeypatch.setattr(ctypes, "WinDLL", lambda name, **_: getattr(fake, name), raising=False)
    if not hasattr(ctypes, "WINFUNCTYPE"):
        monkeypatch.setattr(ctypes, "WINFUNCTYPE", ctypes.CFUNCTYPE, raising=False)
    if not hasattr(ctypes, "get_last_error"):
        monkeypatch.setattr(ctypes, "get_last_error", lambda: 5, raising=False)
    return fake


def test_registers_only_keyboard_and_unhooks_on_stop(win32: FakeWin32) -> None:
    monitor = win32_input_tap.WindowsInputMonitor(lambda _event: None)
    assert monitor.start()
    try:
        assert win32.waiting_for_messages.wait(1)
        assert monitor.start()
        win32.user32.SetWindowsHookExW.assert_called_once()
        hook_kind, _callback, module, thread_id = win32.user32.SetWindowsHookExW.call_args.args
        assert (hook_kind, module, thread_id) == (13, 201, 0)
        win32.user32.PeekMessageW.assert_called_once()
        assert win32.user32.PeekMessageW.call_args.args[-1] == 0
    finally:
        monitor.stop()
    monitor.stop()
    assert win32.unhooked.wait(1)
    win32.user32.PostThreadMessageW.assert_called_once_with(301, win32_input_tap.WM_QUIT, 0, 0)
    win32.user32.UnhookWindowsHookEx.assert_called_once_with(101)


def test_forwards_all_key_events_but_ignores_own_injected_input(win32: FakeWin32) -> None:
    seen: queue.Queue[UserInputEvent] = queue.Queue()
    monitor = win32_input_tap.WindowsInputMonitor(seen.put)
    assert monitor.start()
    try:
        callback = win32.user32.SetWindowsHookExW.call_args.args[1]
        info = win32_input_tap._KBDLLHOOKSTRUCT(vkCode=0x1B, dwExtraInfo=INPUT_EVENT_TAG)
        assert callback(0, 0x0100, ctypes.addressof(info)) == 7
        info.dwExtraInfo = 0
        assert callback(0, 0x0100, ctypes.addressof(info)) == 7
        assert callback(-1, 0, 0) == 7
        event = seen.get(timeout=1)
        assert (event.kind, event.escape, event.tag) == ("key_down", True, 0)
        assert seen.empty()
        assert win32.user32.CallNextHookEx.call_count == 3
    finally:
        monitor.stop()
    assert win32.unhooked.wait(1)


def test_mouse_takeover_only_for_real_events_in_agent_session(
    win32: FakeWin32, monkeypatch: pytest.MonkeyPatch
) -> None:
    seen: queue.Queue[UserInputEvent] = queue.Queue()
    monitor = win32_input_tap.WindowsInputMonitor(seen.put, mouse_takeover=True)
    assert monitor.start()
    try:
        assert win32.waiting_for_messages.wait(1)
        hook, callback, *_ = win32.user32.SetWindowsHookExW.call_args.args
        assert hook == 14
        info = win32_input_tap._MSLLHOOKSTRUCT()
        monkeypatch.setattr(win32_input_tap, "active_pointer", lambda: None)
        callback(0, 0x0200, ctypes.addressof(info))
        monkeypatch.setattr(win32_input_tap, "active_pointer", lambda: "session")
        info.dwExtraInfo = INPUT_EVENT_TAG
        callback(0, 0x0200, ctypes.addressof(info))
        info.dwExtraInfo = 0
        info.flags = 1
        callback(0, 0x0200, ctypes.addressof(info))
        info.flags = 0
        callback(0, 0x0201, ctypes.addressof(info))
        event = seen.get(timeout=1)
        assert (event.kind, event.pointer_session) == ("mouse_down", "session")
        assert seen.empty()
    finally:
        monitor.stop()


def test_cleans_up_when_keyboard_hook_install_fails(win32: FakeWin32) -> None:
    win32.user32.SetWindowsHookExW.return_value = 0
    monitor = win32_input_tap.WindowsInputMonitor(lambda _event: None)
    assert not monitor.start()
    monitor.stop()
    win32.user32.GetMessageW.assert_not_called()
    win32.user32.UnhookWindowsHookEx.assert_not_called()
    win32.user32.PostThreadMessageW.assert_not_called()
