"""Strict app-start RPC: current ready Android session only, never reconnect."""

import threading
from types import SimpleNamespace
from unittest.mock import Mock

import pytest

from gamepilot.devices.android import AndroidController
from gamepilot.protocol import METHOD_DEVICE_APP_START
from gamepilot.rpc.android_app import register


@pytest.fixture
def api():
    handlers = {}
    server = SimpleNamespace(method=lambda name: lambda fn: handlers.setdefault(name, fn))
    controller = AndroidController(serial="same-hardware", display=7)
    controller._connected = True
    controller._scrcpy = Mock(alive=True)
    session = SimpleNamespace(
        started=True, _stop=threading.Event(), _input_lock=threading.Lock(), controller=controller,
    )
    manager = SimpleNamespace(get=Mock(return_value=session), connect=Mock())
    register(server, manager)
    assert METHOD_DEVICE_APP_START == "device.app.start"
    return handlers[METHOD_DEVICE_APP_START], session, manager


def test_exact_contract_targets_current_channel_under_input_lock(api):
    handler, session, manager = api
    channel = session.controller._scrcpy

    def send(package):
        assert package == "com.example.app"
        assert session._input_lock.locked()

    channel.start_application.side_effect = send
    assert handler({"deviceId": "android:s:display:7", "packageName": "com.example.app"}) == {"ok": True}
    manager.get.assert_called_once_with("android:s:display:7")
    channel.start_application.assert_called_once_with("com.example.app")
    manager.connect.assert_not_called()


@pytest.mark.parametrize("params", [
    {}, {"deviceId": "android:s"}, {"packageName": "com.a"},
    {"deviceId": "android:s", "packageName": "com.a", "displayId": 1},
    *[{"deviceId": value, "packageName": "com.a"} for value in (None, True, 1, "", " ", " android:s", "android:s ")],
    *[{"deviceId": "android:s", "packageName": value}
      for value in (None, 1, True, "", "com.a ", "com.a;reboot", "?com.a", "+com.a", "a." + "b" * 254)],
])
def test_invalid_params_before_lookup(api, params):
    handler, session, manager = api
    with pytest.raises(ValueError):
        handler(params)
    manager.get.assert_not_called()
    manager.connect.assert_not_called()
    session.controller._scrcpy.start_application.assert_not_called()


@pytest.mark.parametrize("state", ["stopped", "not-started", "disconnected", "no-channel", "dead-channel", "non-android", "no-serial"])
def test_non_ready_session_rejected(api, state):
    handler, session, manager = api
    channel = session.controller._scrcpy
    if state == "stopped":
        session._stop.set()
    elif state == "not-started":
        session.started = False
    elif state == "disconnected":
        session.controller._connected = False
    elif state == "no-channel":
        session.controller._scrcpy = None
    elif state == "dead-channel":
        channel.alive = False
    elif state == "non-android":
        session.controller = object()
    else:
        session.controller.serial = ""
    with pytest.raises((ValueError, RuntimeError)):
        handler({"deviceId": "android:s", "packageName": "com.a"})
    channel.start_application.assert_not_called()
    manager.connect.assert_not_called()


def test_missing_session_no_reconnect(api):
    handler, _, manager = api
    manager.get.side_effect = ValueError("设备未连接")
    with pytest.raises(ValueError, match="设备未连接"):
        handler({"deviceId": "missing", "packageName": "com.a"})
    manager.connect.assert_not_called()


def test_transport_error_propagates_without_reconnect(api):
    handler, session, manager = api
    session.controller._scrcpy.start_application.side_effect = OSError("broken")
    with pytest.raises(OSError, match="broken"):
        handler({"deviceId": "android:s", "packageName": "com.a"})
    manager.connect.assert_not_called()
