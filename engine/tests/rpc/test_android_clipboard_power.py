"""Strict Android utility RPC contracts and nonblocking session lifecycle."""

import threading
from concurrent.futures import ThreadPoolExecutor
from types import SimpleNamespace
from unittest.mock import Mock

import pytest

from gamepilot.rpc.realtime_input import register


@pytest.fixture
def api():
    handlers = {}
    server = SimpleNamespace(method=lambda name: lambda fn: handlers.setdefault(name, fn))
    controller = SimpleNamespace(
        scheme="Android", channel="scrcpy", clipboard_copy=Mock(return_value="中文\n"), screen_power=Mock()
    )
    session = SimpleNamespace(controller=controller, _stop=threading.Event(), _input_lock=threading.Lock())
    manager = SimpleNamespace(get=Mock(return_value=session))
    register(server, manager)
    return handlers, session, manager


def test_results_and_controller_delegation(api):
    handlers, session, manager = api
    assert handlers["device.clipboard.copy"]({"deviceId": "android:1"}) == {"text": "中文\n"}
    for on in (False, True):
        assert handlers["device.screenPower"]({"deviceId": "android:1", "on": on}) == {"ok": True}
    assert session.controller.clipboard_copy.call_count == 1
    assert [call.args for call in session.controller.screen_power.call_args_list] == [(False,), (True,)]
    manager.get.assert_called_with("android:1")


@pytest.mark.parametrize("method,params", [
    ("device.clipboard.copy", {}),
    ("device.clipboard.copy", {"deviceId": "android:1", "timeout": 2}),
    ("device.screenPower", {"deviceId": "android:1"}),
    *[("device.screenPower", {"deviceId": "android:1", "on": on}) for on in (0, 1, None, "true", [])],
    ("device.screenPower", {"deviceId": "android:1", "on": True, "extra": 1}),
    *[("device.clipboard.copy", {"deviceId": identity}) for identity in (None, 1, "", " ", " android:1")],
])
def test_strict_parameters(api, method, params):
    handlers, session, manager = api
    with pytest.raises(ValueError):
        handlers[method](params)
    manager.get.assert_not_called()
    session.controller.clipboard_copy.assert_not_called()
    session.controller.screen_power.assert_not_called()


@pytest.mark.parametrize("scheme,channel", [("ios", "scrcpy"), ("windows", "scrcpy"), ("synthetic", "scrcpy"), ("Android", "adb")])
@pytest.mark.parametrize("method,extra", [("device.clipboard.copy", {}), ("device.screenPower", {"on": False})])
def test_other_platforms_and_fallback_rejected(api, scheme, channel, method, extra):
    handlers, session, _ = api
    session.controller.scheme, session.controller.channel = scheme, channel
    with pytest.raises(RuntimeError, match="Android scrcpy"):
        handlers[method]({"deviceId": "device:1", **extra})
    session.controller.clipboard_copy.assert_not_called()
    session.controller.screen_power.assert_not_called()


@pytest.mark.parametrize("method,extra", [("device.clipboard.copy", {}), ("device.screenPower", {"on": True})])
def test_stopped_session_rejected(api, method, extra):
    handlers, session, _ = api
    session._stop.set()
    with pytest.raises(RuntimeError, match="会话已关闭"):
        handlers[method]({"deviceId": "android:1", **extra})


def test_copy_wait_does_not_hold_input_lock_and_stop_invalidates_result(api):
    handlers, session, _ = api
    entered, release = threading.Event(), threading.Event()

    def copy():
        entered.set()
        assert release.wait(2)
        return "late"

    session.controller.clipboard_copy = copy
    with ThreadPoolExecutor() as pool:
        pending = pool.submit(handlers["device.clipboard.copy"], {"deviceId": "android:1"})
        assert entered.wait(1)
        assert session._input_lock.acquire(timeout=0.2)
        session._input_lock.release()
        session._stop.set()
        release.set()
        with pytest.raises(RuntimeError, match="会话已关闭"):
            pending.result(1)


def test_controller_copy_failure_propagates(api):
    handlers, session, _ = api
    session.controller.clipboard_copy.side_effect = TimeoutError("copy timeout")
    with pytest.raises(TimeoutError):
        handlers["device.clipboard.copy"]({"deviceId": "android:1"})
