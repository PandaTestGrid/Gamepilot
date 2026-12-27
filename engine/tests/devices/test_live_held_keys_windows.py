"""Exercise real Win32 key messages in a private, non-activating test window via RPC."""

from __future__ import annotations

import io
import json
import os
import subprocess
import sys
import time
from pathlib import Path

import pytest

from gamepilot.devices import windows
from gamepilot.project import Project
from gamepilot.rpc.stdio import RpcServer
from gamepilot.sessions.device import DeviceSession

from .test_windows_background_live import AGENT, FIXTURE, TARGET_TITLE, _lines, _wait_line


@pytest.mark.skipif(
    sys.platform != "win32" or os.environ.get("GAMEPILOT_WINDOWS_LIVE") != "1",
    reason="opt-in Windows test fixture",
)
def test_held_keys_across_rpc_calls(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    def forbidden(*_args: object, **_kwargs: object) -> None:
        raise AssertionError("the isolated fixture cannot use global input")

    monkeypatch.setattr(windows.win32_input, "send_key_global", forbidden)
    monkeypatch.setattr(windows.WindowsWindowController, "_ensure_foreground", forbidden)
    target = subprocess.Popen(
        [sys.executable, "-c", FIXTURE, TARGET_TITLE],
        stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
    )
    session = None
    try:
        lines, reader = _lines(target)
        hwnd = int(_wait_line(lines, "ready").split()[1])
        controller = windows.WindowsWindowController(hwnd=hwnd, post="sync", capture="printwindow")
        controller.connect()
        session = DeviceSession(
            "windows:fixture", controller, Project(root=str(tmp_path)).ensure(), lambda *_: None
        )
        output = io.StringIO()
        server = RpcServer(io.StringIO(), output)
        server.sessions.sessions["windows:fixture"] = session

        def rpc(method: str, **values: object) -> dict:
            params = {"deviceId": "windows:fixture", "owner": AGENT, **values}
            server.handle_line(json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}))
            reply = json.loads(output.getvalue().splitlines()[-1])
            assert "error" not in reply, reply
            return reply["result"]

        rpc("device.control.acquire")
        assert rpc("device.keyboard.hold", op="down", keys=["w"])["heldKeys"] == ["w"]
        assert _wait_line(lines, "key ") == "key 87"
        started = time.monotonic()
        while time.monotonic() - started < 10.5:
            time.sleep(1)
            rpc("device.keyboard.hold", op="heartbeat", keys=[])
        assert rpc("device.keyboard.hold", op="down", keys=["a"])["heldKeys"] == ["w", "a"]
        rpc("device.key", key="space")
        rpc("device.keyboard.hold", op="up", keys=["a"])
        rpc("device.control.release")
        events = []
        while len(events) < 5:
            line = lines.get(timeout=3)
            if line.startswith(("key ", "up ")):
                events.append(line)
        assert events == ["key 65", "key 32", "up 32", "up 65", "up 87"]
    finally:
        if session:
            session.stop()
        target.terminate()
        target.wait(timeout=3)
        reader.join(timeout=1)
        if target.stdout:
            target.stdout.close()
        if target.stderr:
            target.stderr.close()
