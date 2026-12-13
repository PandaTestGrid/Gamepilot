"""RPC connects a new owner session without touching its source session."""

import threading
from types import SimpleNamespace
from unittest.mock import Mock

import pytest

from gamepilot.devices.android import AndroidController
from gamepilot.rpc.android_virtual_display import register
from gamepilot.rpc.device_factory import device_id_for, parse_device_uri


class Server:
    def __init__(self):
        self.methods = {}

    def method(self, name):
        def decorate(handler):
            self.methods[name] = handler
            return handler

        return decorate


def test_create_uses_normal_manager_connect_and_keeps_main():
    controller = AndroidController(serial="s")
    controller._connected = True
    source = SimpleNamespace(controller=controller, started=True, _stop=threading.Event())
    manager = SimpleNamespace(get=Mock(return_value=source), connect=Mock())
    manager.connect.side_effect = lambda uri: SimpleNamespace(device_id=device_id_for(*parse_device_uri(uri)))
    server = Server()
    register(server, manager)
    result = server.methods["device.virtualDisplay.create"](
        {
            "deviceId": "android:s",
            "width": 1080,
            "height": 1920,
            "dpi": 320,
            "packageName": "com.example.app",
        }
    )
    assert result["deviceId"].startswith("android:s:virtual:")
    assert manager.get.call_args.args == ("android:s",)
    manager.connect.assert_called_once_with(result["uri"])
    assert source.controller is controller
    assert controller._scrcpy is None


def test_non_android_rejected():
    manager = SimpleNamespace(get=Mock(return_value=SimpleNamespace(controller=object())))
    server = Server()
    register(server, manager)
    with pytest.raises(ValueError, match="Android"):
        server.methods["device.apps"]({"deviceId": "windows:1"})


def test_apps_uses_localized_scrcpy_list(monkeypatch):
    from gamepilot.devices.android_virtual_display import list_apps

    execute = Mock(
        return_value=SimpleNamespace(
            returncode=0,
            stdout=("List of apps:\n - " + "设置".ljust(30) + " com.android.settings\n").encode(),
            stderr=b"",
        )
    )
    monkeypatch.setattr("gamepilot.devices.android_apps.run_capture", execute)
    controller = SimpleNamespace(
        serial="s", _scrcpy=SimpleNamespace(adb_path="adb", _remote_jar="/data/local/tmp/gamepilot-scrcpy-12345678.jar")
    )
    assert list_apps(controller) == [{"packageName": "com.android.settings", "name": "设置"}]
    assert "list_apps=true" in execute.call_args.args[0]


def test_apps_failure_is_not_empty_success(monkeypatch):
    from gamepilot.devices.android_virtual_display import list_apps

    monkeypatch.setattr(
        "gamepilot.devices.android_apps.run_capture",
        Mock(return_value=SimpleNamespace(returncode=1, stdout=b"", stderr=b"permission denied")),
    )
    with pytest.raises(RuntimeError, match="permission denied"):
        list_apps(
            SimpleNamespace(
                serial="s",
                _scrcpy=SimpleNamespace(adb_path="adb", _remote_jar="/data/local/tmp/gamepilot-scrcpy-12345678.jar"),
            )
        )
