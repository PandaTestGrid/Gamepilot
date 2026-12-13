"""Strict APK RPC contract and existing-session lifecycle, with no real install."""

import threading
from types import SimpleNamespace
from unittest.mock import Mock

import pytest

from gamepilot.rpc.android_apk import register


@pytest.fixture
def api(tmp_path, monkeypatch):
    apk = tmp_path / "selected.apk"
    apk.write_bytes(b"test")
    handlers = {}
    server = SimpleNamespace(method=lambda name: lambda fn: handlers.setdefault(name, fn))
    session = SimpleNamespace(
        started=True,
        _stop=threading.Event(),
        _input_lock=threading.Lock(),
        controller=object(),
    )
    manager = SimpleNamespace(get=Mock(return_value=session))
    install = Mock()
    monkeypatch.setattr("gamepilot.rpc.android_apk.install_apk", install)
    register(server, manager)
    return handlers["device.apk.install"], session, manager, install, str(apk.resolve())


def test_exact_contract_delegates_existing_session(api):
    handler, session, manager, install, path = api
    assert handler({"deviceId": "android:1", "path": path}) == {"ok": True}
    manager.get.assert_called_once_with("android:1")
    install.assert_called_once_with(session.controller, path)


@pytest.mark.parametrize(
    "params",
    [
        {},
        {"deviceId": "android:1"},
        {"path": "x.apk"},
        {"deviceId": "android:1", "path": "x.apk", "launch": True},
        *[{"deviceId": value, "path": "x.apk"} for value in (None, 1, "", " ", " android:1")],
        *[{"deviceId": "android:1", "path": value} for value in (None, 1, "", "missing.apk", "a.apks")],
    ],
)
def test_invalid_parameters_before_session_lookup(api, params):
    handler, _, manager, install, _ = api
    with pytest.raises(ValueError):
        handler(params)
    manager.get.assert_not_called()
    install.assert_not_called()


def test_missing_session_does_not_start_one(api):
    handler, _, manager, install, path = api
    manager.get.side_effect = ValueError("设备未连接")
    with pytest.raises(ValueError, match="设备未连接"):
        handler({"deviceId": "android:missing", "path": path})
    install.assert_not_called()


@pytest.mark.parametrize("stopped", [True, False])
def test_inactive_session_rejected(api, stopped):
    handler, session, _, install, path = api
    if stopped:
        session._stop.set()
    else:
        session.started = False
    with pytest.raises(RuntimeError, match="会话未连接或已关闭"):
        handler({"deviceId": "android:1", "path": path})
    install.assert_not_called()


def test_install_does_not_hold_input_lock_and_closed_session_invalidates_result(api):
    handler, session, _, install, path = api

    def perform(*_args):
        assert session._input_lock.acquire(blocking=False)
        session._input_lock.release()
        session._stop.set()

    install.side_effect = perform
    with pytest.raises(RuntimeError, match="请检查设备安装结果"):
        handler({"deviceId": "android:1", "path": path})


def test_replaced_controller_invalidates_result(api):
    handler, session, _, install, path = api
    install.side_effect = lambda *_args: setattr(session, "controller", object())
    with pytest.raises(RuntimeError, match="关闭或更换"):
        handler({"deviceId": "android:1", "path": path})


def test_install_error_propagates(api):
    handler, _, _, install, path = api
    install.side_effect = RuntimeError("APK 安装失败: INSTALL_FAILED_VERSION_DOWNGRADE")
    with pytest.raises(RuntimeError, match="INSTALL_FAILED_VERSION_DOWNGRADE"):
        handler({"deviceId": "android:1", "path": path})
