from __future__ import annotations

import threading
from types import SimpleNamespace

import pytest
from test_extensions import Models, package

from gamepilot.core.extensions import Extensions
from gamepilot.core.extensions.deviceinput import MIN_INTERVAL, DeviceInputService
from gamepilot.rpc import extensions


class Session:
    def __init__(self):
        self.taps = []

    def tap(self, x, y):
        self.taps.append((x, y))


@pytest.fixture
def service():
    session = Session()
    sessions = SimpleNamespace(get=lambda ident: {"dev": session}[ident])
    now = [0.0]
    sleeps = []

    def sleep(seconds):
        sleeps.append(seconds)
        now[0] += seconds

    service = DeviceInputService(sessions, clock=lambda: now[0], sleep=sleep)
    service.session, service.sleeps = session, sleeps
    return service


def test_tap_forwards_normalized_coordinates_and_rate_limits(service):
    assert service.tap({"deviceId": "dev", "x": 0.25, "y": 1}) == {"tapped": True}
    assert service.session.taps == [(0.25, 1.0)]
    service.tap({"deviceId": "dev", "x": 0, "y": 0.5})
    assert service.session.taps[-1] == (0.0, 0.5)
    assert service.sleeps and service.sleeps[-1] == pytest.approx(MIN_INTERVAL)


@pytest.mark.parametrize(
    "payload",
    [
        {},
        {"deviceId": "dev", "x": 0.5},
        {"deviceId": "dev", "x": 0.5, "y": 0.5, "button": "right"},
        {"deviceId": "", "x": 0.5, "y": 0.5},
        {"deviceId": "dev", "x": -0.1, "y": 0.5},
        {"deviceId": "dev", "x": 0.5, "y": 1.01},
        {"deviceId": "dev", "x": True, "y": 0.5},
        {"deviceId": "dev", "x": float("nan"), "y": 0.5},
        {"deviceId": "dev", "x": "0.5", "y": 0.5},
    ],
)
def test_tap_rejects_invalid_parameters(service, payload):
    with pytest.raises(ValueError):
        service.tap(payload)
    assert service.session.taps == []


def test_tap_unknown_device_fails_loudly(service):
    with pytest.raises(KeyError):
        service.tap({"deviceId": "missing", "x": 0.5, "y": 0.5})


def test_tap_cancelled_never_touches_the_device(service):
    cancelled = threading.Event()
    cancelled.set()
    with pytest.raises(RuntimeError, match="cancelled"):
        service.tap({"deviceId": "dev", "x": 0.5, "y": 0.5}, cancelled)
    assert service.session.taps == []


def test_extension_needs_device_input_permission(tmp_path, service):
    manager = Extensions(tmp_path / "installed", Models())
    manager.configure_input(service)
    manager.install(package(tmp_path, {"permissions": ["storage", "model.infer"]}))
    with pytest.raises(PermissionError, match=r"device\.input"):
        manager.device("test-tool", "device.tap", {"deviceId": "dev", "x": 0.5, "y": 0.5})
    manager.install(package(tmp_path, {"permissions": ["storage", "model.infer", "device.input"]}))
    assert manager.device("test-tool", "device.tap", {"deviceId": "dev", "x": 0.5, "y": 0.5}) == {"tapped": True}
    for method in ("device.swipe", "device.key", "device.screenshot"):
        with pytest.raises(ValueError, match="Unsupported"):
            manager.device("test-tool", method, {})
    manager.set_enabled("test-tool", False)
    with pytest.raises(PermissionError, match="disabled"):
        manager.device("test-tool", "device.tap", {"deviceId": "dev", "x": 0.5, "y": 0.5})


def test_rpc_routes_only_device_tap(monkeypatch):
    seen = []

    class Manager:
        def configure_perf(self, provider):
            self.perf = provider

        def configure_input(self, provider):
            self.provider = provider

        def device(self, ident, method, payload, cancel):
            seen.append((ident, method, payload))
            return {"tapped": True}

    class Server:
        def __init__(self):
            self.handlers = {}

        def method(self, name):
            def decorate(handler):
                self.handlers[name] = handler
                return handler

            return decorate

    manager = Manager()
    monkeypatch.setattr(extensions, "EXTENSIONS", manager)
    server = Server()
    provider = object()
    extensions.register(server, None, provider)
    assert manager.provider is provider
    call = server.handlers["extension.call"]
    assert call({"id": "tool", "method": "device.tap", "params": {"x": 0.5}}) == {"tapped": True}
    assert seen == [("tool", "device.tap", {"x": 0.5})]
    for method in ("device.swipe", "device.input", "device.key"):
        with pytest.raises(ValueError):
            call({"id": "tool", "method": method, "params": {}})
