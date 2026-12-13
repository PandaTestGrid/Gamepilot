"""Public utility RPCs reject stale sessions and unknown parameters."""
import threading
from types import SimpleNamespace
from unittest.mock import Mock

import pytest

from gamepilot.devices.android import AndroidController
from gamepilot.rpc.android_virtual_display import register


@pytest.fixture
def api():
    handlers = {}
    server = SimpleNamespace(method=lambda name: lambda fn: handlers.setdefault(name, fn))
    controller = AndroidController(serial="test")
    controller._connected = True
    session = SimpleNamespace(controller=controller, started=True, _stop=threading.Event())
    manager = SimpleNamespace(get=Mock(return_value=session), connect=Mock())
    register(server, manager)
    return handlers, session, manager


@pytest.mark.parametrize("params", [{}, {"deviceId": "android:test", "extra": 1}])
def test_apps_strict(api, params):
    handlers, _, manager = api
    with pytest.raises(ValueError):
        handlers["device.apps"](params)
    manager.get.assert_not_called()


def test_create_unknown_field(api):
    handlers, _, manager = api
    with pytest.raises(ValueError):
        handlers["device.virtualDisplay.create"]({"deviceId": "android:test", "shell": "bad"})
    manager.connect.assert_not_called()


@pytest.mark.parametrize("state", ["stopped", "not_started", "not_connected"])
def test_stale_source_rejected(api, state):
    handlers, session, manager = api
    if state == "stopped":
        session._stop.set()
    elif state == "not_started":
        session.started = False
    else:
        session.controller._connected = False
    with pytest.raises(RuntimeError, match="未连接或已关闭"):
        handlers["device.apps"]({"deviceId": "android:test"})
    manager.connect.assert_not_called()
