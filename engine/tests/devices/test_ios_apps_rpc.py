"""Connected-controller dispatch for the existing device.apps contract."""

import threading
from types import SimpleNamespace
from unittest.mock import Mock

import pytest

from gamepilot.devices.android import AndroidController
from gamepilot.devices.ios import IosController
from gamepilot.devices.ios_worker import IosWorkerController
from gamepilot.rpc import android_virtual_display as rpc


@pytest.fixture
def api(monkeypatch):
    handlers = {}
    server = SimpleNamespace(method=lambda name: lambda fn: handlers.setdefault(name, fn))
    controller = IosController(udid="selected")
    controller._connected = True
    session = SimpleNamespace(controller=controller, started=True, _stop=threading.Event())
    manager = SimpleNamespace(get=Mock(return_value=session), connect=Mock())
    android_apps = Mock(return_value=[{"packageName": "com.android", "name": "Android"}])
    ios_apps = Mock(return_value=[{"packageName": "com.ios", "name": "iOS"}])
    monkeypatch.setattr(rpc, "list_apps", android_apps)
    monkeypatch.setattr(rpc, "list_ios_apps", ios_apps)
    rpc.register(server, manager)
    return SimpleNamespace(
        handlers=handlers, session=session, manager=manager, android=android_apps, ios=ios_apps,
    )


def test_ios_dispatch_uses_controller_not_id_prefix_and_no_adb_lock(api, monkeypatch):
    lock = Mock()
    monkeypatch.setattr(rpc, "ADB_SERVER_LOCK", lock)
    assert api.handlers["device.apps"]({"deviceId": "selected-identity"}) == {
        "apps": [{"packageName": "com.ios", "name": "iOS"}],
    }
    api.manager.get.assert_called_once_with("selected-identity")
    api.ios.assert_called_once_with(api.session.controller)
    api.android.assert_not_called()
    api.manager.connect.assert_not_called()
    assert lock.mock_calls == []


def test_worker_ios_dispatch_does_not_start_or_message_worker(api):
    controller = IosWorkerController(udid="second-device")
    controller._connected = True
    api.session.controller = controller
    assert api.handlers["device.apps"]({"deviceId": "ios:second-device"}) == {
        "apps": [{"packageName": "com.ios", "name": "iOS"}],
    }
    api.ios.assert_called_once_with(controller)
    api.android.assert_not_called()
    assert controller._worker is None


def test_android_dispatch_unchanged(api):
    controller = AndroidController(serial="android")
    controller._connected = True
    api.session.controller = controller
    assert api.handlers["device.apps"]({"deviceId": "android:android"}) == {
        "apps": [{"packageName": "com.android", "name": "Android"}],
    }
    api.android.assert_called_once_with(controller)
    api.ios.assert_not_called()


@pytest.mark.parametrize("state", ["stopped", "not_started", "not_connected", "missing_udid"])
def test_invalid_ios_state_never_enumerates(api, state):
    if state == "stopped":
        api.session._stop.set()
    elif state == "not_started":
        api.session.started = False
    elif state == "not_connected":
        api.session.controller._connected = False
    else:
        api.session.controller.udid = ""
    with pytest.raises((ValueError, RuntimeError)):
        api.handlers["device.apps"]({"deviceId": "ios:selected"})
    api.ios.assert_not_called()
    api.android.assert_not_called()


@pytest.mark.parametrize("params", [
    {}, {"deviceId": "ios:selected", "extra": True}, {"deviceId": ""},
    {"deviceId": " ios:selected"}, {"deviceId": "ios:selected "}, {"deviceId": 3},
])
def test_strict_contract(api, params):
    with pytest.raises(ValueError):
        api.handlers["device.apps"](params)
    api.manager.get.assert_not_called()
    api.ios.assert_not_called()


def test_ios_errors_are_not_empty_success(api):
    api.ios.side_effect = RuntimeError("locked")
    with pytest.raises(RuntimeError, match="locked"):
        api.handlers["device.apps"]({"deviceId": "ios:selected"})


@pytest.mark.parametrize("method,params", [
    ("device.showTouches.get", {"deviceId": "ios:selected"}),
    ("device.showTouches.set", {"deviceId": "ios:selected", "enabled": True}),
    ("device.virtualDisplay.create", {
        "deviceId": "ios:selected", "width": 800, "height": 600, "dpi": 160, "packageName": "com.ios",
    }),
])
def test_other_utilities_remain_android_only(api, method, params):
    with pytest.raises(ValueError, match="Android"):
        api.handlers[method](params)
    api.manager.connect.assert_not_called()
    api.ios.assert_not_called()
