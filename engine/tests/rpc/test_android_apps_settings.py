"""Connected-only strict app-list/show-touches RPC contracts."""

import threading
from types import SimpleNamespace
from unittest.mock import Mock

import pytest

from gamepilot.devices.android import AndroidController
from gamepilot.rpc.android_virtual_display import register


@pytest.fixture
def api(monkeypatch):
    handlers = {}
    server = SimpleNamespace(method=lambda name: lambda fn: handlers.setdefault(name, fn))
    controller = AndroidController(serial="test")
    controller._connected = True
    session = SimpleNamespace(controller=controller, started=True, _stop=threading.Event())
    manager = SimpleNamespace(get=Mock(return_value=session), connect=Mock())
    apps = Mock(return_value=[{"name": "微信", "packageName": "com.tencent.mm"}])
    get = Mock(return_value=True)
    put = Mock(return_value=False)
    monkeypatch.setattr("gamepilot.rpc.android_virtual_display.list_apps", apps)
    monkeypatch.setattr("gamepilot.rpc.android_virtual_display.get_show_touches", get)
    monkeypatch.setattr("gamepilot.rpc.android_virtual_display.set_show_touches", put)
    register(server, manager)
    return handlers, session, manager, apps, get, put


def test_registered_contracts(api):
    handlers, session, manager, apps, get, put = api
    assert handlers["device.apps"]({"deviceId": "android:test"}) == {
        "apps": [{"name": "微信", "packageName": "com.tencent.mm"}]
    }
    assert handlers["device.showTouches.get"]({"deviceId": "android:test"}) == {"enabled": True}
    assert handlers["device.showTouches.set"]({"deviceId": "android:test", "enabled": False}) == {
        "ok": True, "enabled": False
    }
    apps.assert_called_once_with(session.controller)
    get.assert_called_once_with(session.controller)
    put.assert_called_once_with(session.controller, False)
    manager.connect.assert_not_called()


@pytest.mark.parametrize("method", ["device.apps", "device.showTouches.get", "device.showTouches.set"])
@pytest.mark.parametrize("device_id", [None, 1, "", " ", " android:test", "android:test "])
def test_strict_identity(api, method, device_id):
    handlers, _, manager, apps, get, put = api
    params = {"deviceId": device_id}
    if method.endswith(".set"):
        params["enabled"] = True
    with pytest.raises(ValueError):
        handlers[method](params)
    manager.get.assert_not_called()
    apps.assert_not_called()
    get.assert_not_called()
    put.assert_not_called()


@pytest.mark.parametrize("method,params", [
    ("device.apps", {}), ("device.apps", {"deviceId": "x", "query": "x"}),
    ("device.showTouches.get", {}), ("device.showTouches.get", {"deviceId": "x", "enabled": True}),
    ("device.showTouches.set", {"deviceId": "x"}),
    ("device.showTouches.set", {"enabled": True}),
    ("device.showTouches.set", {"deviceId": "x", "enabled": True, "extra": 1}),
    *[("device.showTouches.set", {"deviceId": "x", "enabled": v}) for v in (None, 0, 1, "true", {}, [])],
])
def test_exact_fields_and_boolean(api, method, params):
    handlers, _, manager, _, _, put = api
    with pytest.raises(ValueError):
        handlers[method](params)
    manager.get.assert_not_called()
    put.assert_not_called()


@pytest.mark.parametrize("method", ["device.apps", "device.showTouches.get", "device.showTouches.set"])
@pytest.mark.parametrize("state", ["missing", "stopped", "not_started", "disconnected", "no_serial", "not_android"])
def test_connected_android_only(api, method, state):
    handlers, session, manager, apps, get, put = api
    if state == "missing":
        manager.get.side_effect = ValueError("missing")
    elif state == "stopped":
        session._stop.set()
    elif state == "not_started":
        session.started = False
    elif state == "disconnected":
        session.controller._connected = False
    elif state == "no_serial":
        session.controller.serial = ""
    else:
        session.controller = object()
    params = {"deviceId": "android:test"}
    if method.endswith(".set"):
        params["enabled"] = True
    with pytest.raises((ValueError, RuntimeError)):
        handlers[method](params)
    apps.assert_not_called()
    get.assert_not_called()
    put.assert_not_called()
    manager.connect.assert_not_called()


def test_backend_error_not_hidden(api):
    handlers, _, _, apps, get, put = api
    for method, helper in [("device.apps", apps), ("device.showTouches.get", get), ("device.showTouches.set", put)]:
        helper.side_effect = RuntimeError("Permission denied")
        params = {"deviceId": "android:test"}
        if method.endswith(".set"):
            params["enabled"] = True
        with pytest.raises(RuntimeError, match="Permission denied"):
            handlers[method](params)
