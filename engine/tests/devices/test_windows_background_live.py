"""Live Windows check: AI posts to a background target without moving pointer/focus.

Run explicitly on an interactive desktop with ``GAMEPILOT_WINDOWS_LIVE=1``.
The ordinary suite skips it because it creates real windows.
"""

from __future__ import annotations

import contextlib
import ctypes
import os
import queue
import subprocess
import sys
import threading
import time
from pathlib import Path

import pytest

from gamepilot.devices import windows
from gamepilot.project import Project
from gamepilot.sessions.device import DeviceSession

AGENT = "agent:00000000-0000-4000-8000-000000000011"
TARGET_TITLE = "GamePilot AI Background Fixture"

FIXTURE = r"""
import ctypes, sys
from ctypes import wintypes as w
title = sys.argv[1]
user32, kernel32 = ctypes.windll.user32, ctypes.windll.kernel32
LRESULT = ctypes.c_ssize_t
WNDPROC = ctypes.WINFUNCTYPE(LRESULT, w.HWND, w.UINT, w.WPARAM, w.LPARAM)
class WNDCLASSEXW(ctypes.Structure):
    _fields_ = [
        ("cbSize", w.UINT), ("style", w.UINT), ("lpfnWndProc", WNDPROC),
        ("cbClsExtra", ctypes.c_int), ("cbWndExtra", ctypes.c_int),
        ("hInstance", w.HINSTANCE), ("hIcon", w.HANDLE), ("hCursor", w.HANDLE),
        ("hbrBackground", w.HANDLE), ("lpszMenuName", w.LPCWSTR),
        ("lpszClassName", w.LPCWSTR), ("hIconSm", w.HANDLE),
    ]
user32.DefWindowProcW.argtypes = [w.HWND, w.UINT, w.WPARAM, w.LPARAM]
user32.DefWindowProcW.restype = LRESULT
user32.CreateWindowExW.argtypes = [w.DWORD, w.LPCWSTR, w.LPCWSTR, w.DWORD, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int, w.HWND, w.HMENU, w.HINSTANCE, ctypes.c_void_p]
user32.CreateWindowExW.restype = w.HWND
user32.GetMessageW.argtypes = [ctypes.POINTER(w.MSG), w.HWND, w.UINT, w.UINT]
user32.GetMessageW.restype = ctypes.c_int
@WNDPROC
def proc(hwnd, msg, wp, lp):
    if msg == 0x0201:
        print(f"click {lp & 0xffff} {(lp >> 16) & 0xffff}", flush=True)
    elif msg == 0x0100:
        print(f"key {wp}", flush=True)
    elif msg == 0x0101:
        print(f"up {wp}", flush=True)
    elif msg == 0x0102:
        print(f"char {wp}", flush=True)
    if msg == 0x0002:
        user32.PostQuitMessage(0)
        return 0
    return user32.DefWindowProcW(hwnd, msg, wp, lp)
kernel32.GetModuleHandleW.restype = w.HINSTANCE
hinst = kernel32.GetModuleHandleW(None)
cls = WNDCLASSEXW(cbSize=ctypes.sizeof(WNDCLASSEXW), lpfnWndProc=proc, hInstance=hinst,
                  hbrBackground=6, lpszClassName="GamePilotFixture_target")
assert user32.RegisterClassExW(ctypes.byref(cls))
hwnd = user32.CreateWindowExW(0x08000000, "GamePilotFixture_target", title, 0x10CF0000, -20000, -20000, 420, 320, None, None, hinst, None)
assert hwnd
user32.ShowWindow(hwnd, 4)  # SW_SHOWNOACTIVATE
user32.UpdateWindow(hwnd)
print(f"ready {hwnd}", flush=True)
message = w.MSG()
while user32.GetMessageW(ctypes.byref(message), None, 0, 0) > 0:
    user32.TranslateMessage(ctypes.byref(message))
    user32.DispatchMessageW(ctypes.byref(message))
"""


def _lines(process: subprocess.Popen[str]) -> tuple[queue.Queue[str], threading.Thread]:
    lines: queue.Queue[str] = queue.Queue()

    def read() -> None:
        assert process.stdout is not None
        for line in process.stdout:
            lines.put(line.strip())
        if process.stderr is not None:
            lines.put("exit: " + process.stderr.read())

    thread = threading.Thread(target=read, daemon=True)
    thread.start()
    return lines, thread


def _wait_line(lines: queue.Queue[str], prefix: str, timeout: float = 8.0) -> str:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        try:
            line = lines.get(timeout=0.2)
        except queue.Empty:
            continue
        if line.startswith(prefix):
            return line
        if line.startswith("exit:"):
            raise AssertionError(line)
    raise AssertionError(f"fixture did not emit {prefix!r}")


@pytest.mark.parametrize("post", ["sync", "message"])
@pytest.mark.skipif(
    sys.platform != "win32" or os.environ.get("GAMEPILOT_WINDOWS_LIVE") != "1",
    reason="requires an interactive Windows desktop",
)
def test_agent_input_posts_background_messages_without_moving_pointer_or_focus(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    post: str,
) -> None:
    target = subprocess.Popen(
        [sys.executable, "-c", FIXTURE, TARGET_TITLE],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    session: DeviceSession | None = None
    try:
        target_lines, target_reader = _lines(target)
        target_hwnd = int(_wait_line(target_lines, "ready").split()[1])
        assert target_hwnd
        foreground_before = ctypes.windll.user32.GetForegroundWindow()
        assert foreground_before != target_hwnd
        controller = windows.WindowsWindowController(
            hwnd=target_hwnd,
            post=post,
            activate=True,
            restore_cursor=True,
            capture="printwindow",
        )

        def forbidden(*_args: object, **_kwargs: object) -> None:
            raise AssertionError("AI background input called a foreground/cursor API")

        monkeypatch.setattr(windows.win32_input, "send_global", forbidden)
        monkeypatch.setattr(windows.win32_input, "send_key_global", forbidden)
        monkeypatch.setattr(windows.win32_input, "send_unicode_global", forbidden)
        monkeypatch.setattr(windows.win32_input, "restore_cursor", forbidden)
        monkeypatch.setattr(windows.win32_input, "restore_previous_focus", forbidden)
        monkeypatch.setattr(windows.WindowsWindowController, "_ensure_foreground", forbidden)
        monkeypatch.setattr(windows.WindowsWindowController, "_send_global", forbidden)
        monkeypatch.setattr(windows.WindowsWindowController, "_send_key_global", forbidden)
        controller.connect()
        session = DeviceSession(
            "windows:background-live",
            controller,
            Project(root=str(tmp_path)).ensure(),
            lambda *_args: None,
        )
        session.acquire_agent_input(AGENT)
        session.tap(0.5, 0.5, AGENT)
        session.press("space", AGENT)
        session.text("A", AGENT)
        session.release_agent_input(AGENT)

        assert ctypes.windll.user32.GetForegroundWindow() == foreground_before

        events: list[str] = []
        deadline = time.monotonic() + 4
        while time.monotonic() < deadline and not (
            any(line.startswith("click ") for line in events)
            and any(line.startswith("key ") for line in events)
            and any(line.startswith("char ") for line in events)
        ):
            with contextlib.suppress(queue.Empty):
                events.append(target_lines.get(timeout=0.2))

        assert ctypes.windll.user32.GetForegroundWindow() == foreground_before
        assert any(line.startswith("click ") for line in events), events
        assert any(line.startswith("key ") for line in events), events
        assert any(line.startswith("char ") for line in events), events
    finally:
        if session is not None:
            session.stop()
        target.terminate()
        try:
            target.wait(timeout=3)
        except subprocess.TimeoutExpired:
            target.kill()
            target.wait(timeout=3)
        if target.stdout is not None:
            target.stdout.close()
        if target.stderr is not None:
            target.stderr.close()
        if "target_reader" in locals():
            target_reader.join(timeout=1)
