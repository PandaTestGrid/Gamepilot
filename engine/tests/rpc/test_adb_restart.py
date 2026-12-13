"""ADB restart contract and lifecycle races; no real adb subprocesses or devices."""

from __future__ import annotations

import io
import json
import subprocess
import threading
from concurrent.futures import ThreadPoolExecutor
from types import SimpleNamespace
from typing import Any

import pytest

from gamepilot.devices import android, android_discovery
from gamepilot.devices.adb_server import ADB_SERVER_LOCK
from gamepilot.protocol import METHOD_DEVICE_ADB_RESTART
from gamepilot.rpc import adb
from gamepilot.rpc.stdio import RpcServer


@pytest.fixture()
def server(tmp_path: Any, monkeypatch: pytest.MonkeyPatch) -> tuple[RpcServer, io.StringIO, list[Any]]:
    monkeypatch.setenv("GAMEPILOT_WORKSPACE_DIR", str(tmp_path / "workspace"))
    monkeypatch.setenv("GAMEPILOT_CONFIG_DIR", str(tmp_path / "config"))
    monkeypatch.delenv("GAMEPILOT_PROJECT_DIR", raising=False)
    monkeypatch.delenv("ANDROID_ADB_SERVER_HOST", raising=False)
    monkeypatch.delenv("ANDROID_ADB_SERVER_PORT", raising=False)
    monkeypatch.setattr(android, "_adb_binary", lambda: "fake adb/adb.exe")
    calls: list[Any] = []

    def run(command: list[str], **kwargs: Any) -> subprocess.CompletedProcess[bytes]:
        calls.append((command, kwargs))
        return subprocess.CompletedProcess(command, 0, b"daemon started\n", b"")

    # Mock at the subprocess boundary, verifying proc.run_capture really captures output.
    monkeypatch.setattr(subprocess, "run", run)
    out = io.StringIO()
    rpc = RpcServer(io.StringIO(), out)
    yield rpc, out, calls
    rpc.discovery.stop()


def test_restart_registered_captures_output_and_only_disconnects_android(server: Any) -> None:
    rpc, out, calls = server
    stopped = []
    for device_id in ("android:usb", "android:emu:42", "ios:phone", "windows:123", "synthetic:test"):
        rpc.sessions.sessions[device_id] = SimpleNamespace(stop=lambda key=device_id: stopped.append(key))
    original_disconnect = rpc.sessions.disconnect
    disconnected = []

    def disconnect(device_id: str) -> None:
        disconnected.append(device_id)
        assert not calls  # notification and cleanup precede even kill-server
        original_disconnect(device_id)

    rpc.sessions.disconnect = disconnect
    rpc.handle_line(json.dumps({"jsonrpc": "2.0", "id": 1, "method": METHOD_DEVICE_ADB_RESTART, "params": {}}))
    frames = [json.loads(line) for line in out.getvalue().splitlines()]
    assert frames[:2] == [
        {"jsonrpc": "2.0", "method": "device.disconnected", "params": {"deviceId": key}}
        for key in ("android:usb", "android:emu:42")
    ]
    assert frames[-1]["result"] == {
        "ok": True,
        "adbPath": "fake adb/adb.exe",
        "disconnectedDeviceIds": ["android:usb", "android:emu:42"],
    }
    assert disconnected == stopped == ["android:usb", "android:emu:42"]
    assert set(rpc.sessions.sessions) == {"ios:phone", "windows:123", "synthetic:test"}
    assert [call[0] for call in calls] == [
        ["fake adb/adb.exe", "-H", "127.0.0.1", "-P", "5037", operation]
        for operation in ("kill-server", "start-server")
    ]
    for _, kwargs in calls:
        assert kwargs["capture_output"] is True
        assert kwargs["text"] is False
        assert kwargs["check"] is True
        assert kwargs["stdin"] == subprocess.DEVNULL
        assert 0 < kwargs["timeout"] <= adb.COMMAND_TIMEOUT


def test_restart_respects_discovery_endpoint(server: Any, monkeypatch: pytest.MonkeyPatch) -> None:
    rpc, _, calls = server
    monkeypatch.setenv("ANDROID_ADB_SERVER_HOST", "192.0.2.10")
    monkeypatch.setenv("ANDROID_ADB_SERVER_PORT", "15037")
    result = rpc._handlers[METHOD_DEVICE_ADB_RESTART]({})
    assert result["disconnectedDeviceIds"] == []
    assert all(command[1:5] == ["-H", "192.0.2.10", "-P", "15037"] for command, _ in calls)


@pytest.mark.parametrize("port", ["invalid", "0", "65536"])
def test_invalid_endpoint_fails_before_disconnect(server: Any, monkeypatch: pytest.MonkeyPatch, port: str) -> None:
    rpc, _, calls = server
    monkeypatch.setenv("ANDROID_ADB_SERVER_PORT", port)
    rpc.sessions.sessions["android:usb"] = SimpleNamespace(stop=lambda: pytest.fail("must not disconnect"))
    with pytest.raises(ValueError, match="ANDROID_ADB_SERVER_PORT"):
        rpc._handlers[METHOD_DEVICE_ADB_RESTART]({})
    assert calls == []


@pytest.mark.parametrize("operation", ["kill-server", "start-server"])
@pytest.mark.parametrize("failure", ["missing", "timeout", "exit"])
def test_meaningful_failures_release_lock(
    server: Any, monkeypatch: pytest.MonkeyPatch, operation: str, failure: str
) -> None:
    rpc, _, calls = server

    def run(command: list[str], **_kwargs: Any) -> subprocess.CompletedProcess[bytes]:
        calls.append(command)
        if command[-1] == operation:
            if failure == "missing":
                raise FileNotFoundError("executable not found")
            if failure == "timeout":
                raise subprocess.TimeoutExpired(command, 10)
            raise subprocess.CalledProcessError(7, command, b"", b"port occupied")
        return subprocess.CompletedProcess(command, 0, b"", b"")

    monkeypatch.setattr(subprocess, "run", run)
    expected = {"missing": "Cannot run ADB", "timeout": "timed out", "exit": "exit 7.*port occupied"}[failure]
    with pytest.raises(RuntimeError, match=expected):
        rpc._handlers[METHOD_DEVICE_ADB_RESTART]({})
    assert len(calls) == (1 if operation == "kill-server" else 2)
    # Check from a different thread: reentrancy must not mask a leaked lock.
    with ThreadPoolExecutor(max_workers=1) as pool:

        def acquire() -> bool:
            acquired = ADB_SERVER_LOCK.acquire(timeout=0.1)
            if acquired:
                ADB_SERVER_LOCK.release()
            return acquired

        assert pool.submit(acquire).result(timeout=2)


def test_disconnect_failure_does_not_kill_server(server: Any, monkeypatch: pytest.MonkeyPatch) -> None:
    rpc, _, calls = server
    rpc.sessions.sessions["android:usb"] = SimpleNamespace(stop=lambda: None)

    def disconnect(_device_id: str) -> None:
        raise RuntimeError("capture cleanup failed")

    monkeypatch.setattr(rpc.sessions, "disconnect", disconnect)
    with pytest.raises(RuntimeError, match="capture cleanup failed"):
        rpc._handlers[METHOD_DEVICE_ADB_RESTART]({})
    assert calls == []


def test_concurrent_restarts_are_serialized(server: Any, monkeypatch: pytest.MonkeyPatch) -> None:
    rpc, _, calls = server
    entered = threading.Event()
    release = threading.Event()
    second_started = threading.Event()

    def run(command: list[str], **_kwargs: Any) -> subprocess.CompletedProcess[bytes]:
        calls.append(command[-1])
        if len(calls) == 1:
            entered.set()
            assert release.wait(3)
        return subprocess.CompletedProcess(command, 0, b"", b"")

    def second() -> Any:
        second_started.set()
        return rpc._handlers[METHOD_DEVICE_ADB_RESTART]({})

    monkeypatch.setattr(subprocess, "run", run)
    with ThreadPoolExecutor(max_workers=2) as pool:
        first = pool.submit(rpc._handlers[METHOD_DEVICE_ADB_RESTART], {})
        assert entered.wait(2)
        other = pool.submit(second)
        try:
            assert second_started.wait(2)
            assert calls == ["kill-server"]
        finally:
            release.set()
        assert first.result(timeout=3)["ok"]
        assert other.result(timeout=3)["ok"]
    assert calls == ["kill-server", "start-server", "kill-server", "start-server"]


def test_discovery_cannot_auto_start_between_kill_and_start(server: Any, monkeypatch: pytest.MonkeyPatch) -> None:
    rpc, _, calls = server
    attempting = threading.Event()
    monitor = rpc.discovery._android

    def open_locked(_service: str) -> Any:
        calls.append("discovery-auto-start")
        return None

    def discover() -> None:
        attempting.set()
        monitor._open("host:track-devices-l")

    monkeypatch.setattr(monitor, "_open_locked", open_locked)
    with ThreadPoolExecutor(max_workers=1) as pool:

        def run(command: list[str], **_kwargs: Any) -> subprocess.CompletedProcess[bytes]:
            calls.append(command[-1])
            if command[-1] == "kill-server":
                pool.submit(discover)
                assert attempting.wait(2)
                assert calls == ["kill-server"]
            return subprocess.CompletedProcess(command, 0, b"", b"")

        monkeypatch.setattr(subprocess, "run", run)
        rpc._handlers[METHOD_DEVICE_ADB_RESTART]({})
    assert calls == ["kill-server", "start-server", "discovery-auto-start"]


def test_android_connect_waits_for_restart_but_other_devices_do_not(
    server: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    rpc, _, calls = server
    attempting = threading.Event()

    def connect_locked(device_id: str, *_args: Any) -> Any:
        calls.append(device_id)
        return None

    def connect_android() -> None:
        attempting.set()
        rpc.sessions.connect("Android:///?serial=new")

    monkeypatch.setattr(rpc.sessions, "_connect_locked", connect_locked)
    with ThreadPoolExecutor(max_workers=2) as pool:

        def run(command: list[str], **_kwargs: Any) -> subprocess.CompletedProcess[bytes]:
            calls.append(command[-1])
            if command[-1] == "kill-server":
                pool.submit(connect_android)
                assert attempting.wait(2)
                pool.submit(rpc.sessions.connect, "Windows:///?hwnd=123").result(timeout=2)
                assert calls == ["kill-server", "windows:123"]
            return subprocess.CompletedProcess(command, 0, b"", b"")

        monkeypatch.setattr(subprocess, "run", run)
        rpc._handlers[METHOD_DEVICE_ADB_RESTART]({})
    assert calls == ["kill-server", "windows:123", "start-server", "android:new"]


def test_restart_lock_wait_is_bounded(server: Any, monkeypatch: pytest.MonkeyPatch) -> None:
    rpc, _, calls = server
    waits = []
    lock = SimpleNamespace(
        acquire=lambda **kwargs: waits.append(kwargs) or False,
        release=lambda: pytest.fail("unacquired lock must not be released"),
    )
    monkeypatch.setattr(adb, "ADB_SERVER_LOCK", lock)
    with pytest.raises(RuntimeError, match="waiting for another ADB operation"):
        rpc._handlers[METHOD_DEVICE_ADB_RESTART]({})
    assert waits == [{"timeout": adb.RESTART_TIMEOUT}]
    assert calls == []


def test_restart_command_budget_includes_lock_wait_and_cleanup(server: Any, monkeypatch: pytest.MonkeyPatch) -> None:
    rpc, _, calls = server
    clock = iter([100.0, 125.0, 131.0])
    monkeypatch.setattr(adb, "time", SimpleNamespace(monotonic=lambda: next(clock)))
    with pytest.raises(RuntimeError, match="timed out before start-server"):
        rpc._handlers[METHOD_DEVICE_ADB_RESTART]({})
    assert len(calls) == 1
    assert calls[0][1]["timeout"] == 5.0


def test_discovery_endpoint_matches_restart(server: Any, monkeypatch: pytest.MonkeyPatch) -> None:
    rpc, _, _ = server
    endpoint = []
    monkeypatch.setenv("ANDROID_ADB_SERVER_HOST", "192.0.2.10")
    monkeypatch.setenv("ANDROID_ADB_SERVER_PORT", "15037")

    def connect(address: Any, **_kwargs: Any) -> Any:
        endpoint.append(address)
        raise OSError("remote unavailable")

    monkeypatch.setattr(android_discovery.socket, "create_connection", connect)
    with pytest.raises(OSError, match="remote unavailable"):
        rpc.discovery._android._open("host:track-devices-l")
    assert endpoint == [("192.0.2.10", 15037)]
