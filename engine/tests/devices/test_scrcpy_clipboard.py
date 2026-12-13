"""Explicit copy response framing/lifecycle and v3.3.4 display power wire bytes."""

import socket
import struct
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import Mock

import pytest

from gamepilot.devices.scrcpy import ScrcpyChannel
from gamepilot.devices.scrcpy_clipboard import DEVICE_CLIPBOARD_MAX_LENGTH


@pytest.fixture
def connection():
    channel = ScrcpyChannel("test", "adb", "server")
    client, device = socket.socketpair()
    channel._control = client
    yield channel, device
    client.close()
    device.close()


def reply(text):
    raw = text.encode("utf-8")
    return b"\x00" + struct.pack(">I", len(raw)) + raw


@pytest.mark.parametrize("text", ["", "中文🙂\n", "same value"])
def test_fragmented_response_skips_ack_and_uhid(connection, text):
    channel, device = connection
    with ThreadPoolExecutor() as pool:
        future = pool.submit(channel.clipboard_copy)
        assert device.recv(2) == b"\x08\x01"
        payload = b"\x01" + struct.pack(">Q", 99) + b"\x02\x00\x01\x00\x03abc" + reply(text)
        for byte in payload:
            device.sendall(bytes([byte]))
        assert future.result(2) == text


def test_timeout_quarantines_late_response_without_breaking_power(connection):
    channel, device = connection
    with pytest.raises(TimeoutError):
        channel.clipboard_copy(0.02)
    assert device.recv(2) == b"\x08\x01"
    device.sendall(reply("stale"))
    with pytest.raises(ConnectionError, match="reconnect"):
        channel.clipboard_copy()
    channel.screen_power(False)
    channel.screen_power(True)
    assert device.recv(4) == b"\x0a\x00\x0a\x01"


def test_concurrent_copy_has_one_reader_and_no_cached_response(connection):
    channel, device = connection
    with ThreadPoolExecutor() as pool:
        first = pool.submit(channel.clipboard_copy)
        assert device.recv(2) == b"\x08\x01"
        second = pool.submit(channel.clipboard_copy)
        device.sendall(reply("one"))
        assert first.result(2) == "one"
        assert device.recv(2) == b"\x08\x01"
        device.sendall(reply("two"))
        assert second.result(2) == "two"


@pytest.mark.parametrize("payload", [b"\x03", b"\x00" + struct.pack(">I", DEVICE_CLIPBOARD_MAX_LENGTH + 1), reply("x")[:-1] + b"\xff"])
def test_malformed_response_quarantines(connection, payload):
    channel, device = connection
    device.sendall(payload)
    with pytest.raises((ValueError, UnicodeError)):
        channel.clipboard_copy()
    with pytest.raises(ConnectionError):
        channel.clipboard_copy()


def test_disconnect_wakes_pending_copy(connection):
    channel, device = connection
    with ThreadPoolExecutor() as pool:
        future = pool.submit(channel.clipboard_copy)
        assert device.recv(2) == b"\x08\x01"
        device.close()
        with pytest.raises(ConnectionError):
            future.result(1)


def test_close_does_not_deadlock_pending_copy(connection):
    channel, device = connection
    channel._kill_remote_server = Mock()
    with ThreadPoolExecutor() as pool:
        future = pool.submit(channel.clipboard_copy)
        assert device.recv(2) == b"\x08\x01"
        channel.close()
        with pytest.raises((ConnectionError, OSError, ValueError)):
            future.result(1)


def test_receive_wait_does_not_hold_send_lock(connection):
    channel, device = connection
    with ThreadPoolExecutor() as pool:
        future = pool.submit(channel.clipboard_copy)
        assert device.recv(2) == b"\x08\x01"
        power = pool.submit(channel.screen_power, True)
        power.result(1)
        assert device.recv(2) == b"\x0a\x01"
        device.sendall(reply("fresh"))
        assert future.result(1) == "fresh"


@pytest.mark.parametrize("value", [0, 1, 2, None, "true"])
def test_power_rejects_non_bool(connection, value):
    channel, _ = connection
    with pytest.raises(ValueError):
        channel.screen_power(value)


def test_partial_response_timeout_and_repeat_copy_same_text(connection):
    channel, device = connection
    with ThreadPoolExecutor() as pool:
        for _ in range(2):
            future = pool.submit(channel.clipboard_copy)
            assert device.recv(2) == b"\x08\x01"
            device.sendall(reply("unchanged"))
            assert future.result(1) == "unchanged"
    device.sendall(b"\x00\x00\x00")
    with pytest.raises(TimeoutError):
        channel.clipboard_copy(0.02)
    with pytest.raises(ConnectionError, match="reconnect"):
        channel.clipboard_copy()


def test_android_controller_delegates_and_rejects_unconnected():
    from gamepilot.devices.android import AndroidController

    controller = AndroidController(serial="test")
    channel = Mock(alive=True)
    channel.clipboard_copy.return_value = "text"
    controller._scrcpy = channel
    with pytest.raises(RuntimeError, match="设备未连接"):
        controller.clipboard_copy()
    with pytest.raises(RuntimeError, match="设备未连接"):
        controller.screen_power(True)
    controller._connected = True
    assert controller.clipboard_copy() == "text"
    controller.screen_power(False)
    channel.screen_power.assert_called_once_with(False)
    controller._scrcpy = None
    with pytest.raises(RuntimeError, match="scrcpy"):
        controller.clipboard_copy()


def test_spawn_disables_clipboard_autosync(monkeypatch):
    channel = ScrcpyChannel("test", "adb", "server")
    channel._remote_jar = "server.jar"
    process = Mock(stderr=None)
    popen = Mock(return_value=process)
    monkeypatch.setattr("gamepilot.devices.scrcpy.subprocess.Popen", popen)
    channel._spawn_server()
    assert "clipboard_autosync=false" in popen.call_args.args[0]
