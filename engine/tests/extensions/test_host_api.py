from __future__ import annotations

import threading
from pathlib import Path

import pytest
from test_extensions import package

from gamepilot.core.extensions import Extensions
from gamepilot.core.extensions.api import ExtensionApi, ExtensionContext
from gamepilot.core.extensions.deviceinput import DeviceInputService
from gamepilot.core.extensions.errors import (
    BUSY,
    CANCELLED,
    INVALID_PARAMS,
    MESSAGE_TOO_LARGE,
    METHOD_NOT_FOUND,
    PERMISSION_DENIED,
    TIMEOUT,
    ExtensionError,
)

ALL = ["storage", "device.read", "device.input", "device.app", "vision.read"]


class FakeController:
    def __init__(self):
        self.display_name = "Phone"
        self.scheme = "android"
        self.launched = []
        self.stopped = []

    def launch_app(self, app_id):
        self.launched.append(app_id)

    def stop_app(self, app_id):
        self.stopped.append(app_id)


class FakeSession:
    def __init__(self):
        self.controller = FakeController()
        self.lock = threading.RLock()
        self.actions = []

    def tap(self, x, y):
        self.actions.append(("tap", x, y))

    def swipe(self, x1, y1, x2, y2, duration):
        self.actions.append(("swipe", x1, y1, x2, y2, duration))

    def press(self, key):
        self.actions.append(("press", key))

    def text(self, value):
        self.actions.append(("text", value))


class FakeSessions:
    def __init__(self):
        self.sessions = {"dev": FakeSession()}

    def get(self, device_id):
        return self.sessions[device_id]


class FakeVision:
    def __init__(self):
        self.calls = []
        self.block = None
        self.entered = threading.Event()
        self.raise_error = None

    def _result(self, name, payload):
        self.calls.append((name, payload))
        if self.block is not None:
            self.entered.set()
            self.block.wait(5)
        if self.raise_error is not None:
            raise self.raise_error
        return {"frameId": "f1", "width": 10, "height": 20, "imageBase64": "abc", "detections": []}

    def capture(self, payload, cancel=None):
        return self._result("capture", payload)

    def detect(self, payload, cancel=None):
        return self._result("detect", payload)

    def match_templates(self, payload, cancel=None):
        return self._result("matchTemplates", payload)

    def detect_classify(self, payload, cancel=None):
        return self._result("detectClassify", payload)

    def classify(self, payload, cancel=None):
        return self._result("classify", payload)


@pytest.fixture
def manager(tmp_path: Path):
    installed = Extensions(tmp_path / "installed")
    installed.install(package(tmp_path, manifest_updates={"permissions": ALL}))
    return installed


@pytest.fixture
def services():
    sessions = FakeSessions()
    vision = FakeVision()
    return sessions, vision


@pytest.fixture
def api(manager, services):
    sessions, vision = services
    return ExtensionApi(manager, sessions, vision, DeviceInputService(sessions))


def context(device_id="dev"):
    return ExtensionContext("test.tool", device_id)


def error_code(call):
    with pytest.raises(ExtensionError) as raised:
        call()
    return raised.value.code


def test_method_table_has_only_public_host_api_and_old_routes_are_gone(api):
    assert error_code(lambda: api.call("test.tool", "vision.chess", {})) == METHOD_NOT_FOUND
    assert error_code(lambda: api.call("test.tool", "model.infer", {})) == METHOD_NOT_FOUND
    assert error_code(lambda: api.call("test.tool", "perf.start", {})) == METHOD_NOT_FOUND


def test_permission_is_enforced_from_manifest(tmp_path: Path, services):
    installed = Extensions(tmp_path / "installed")
    installed.install(package(tmp_path, manifest_updates={"permissions": ["storage"]}))
    sessions, vision = services
    gateway = ExtensionApi(installed, sessions, vision, DeviceInputService(sessions))
    assert error_code(lambda: gateway.call("test.tool", "device.tap", {"deviceId": "dev", "x": 0.5, "y": 0.5}, context=context())) == PERMISSION_DENIED
    assert error_code(lambda: gateway.call("test.tool", "devices.list", {}, context=context())) == PERMISSION_DENIED
    assert error_code(lambda: gateway.call("test.tool", "vision.capture", {"deviceId": "dev"}, context=context())) == PERMISSION_DENIED
    gateway.call("test.tool", "storage.set", {"key": "k", "value": 1}, context=context())
    assert gateway.call("test.tool", "storage.get", {"key": "k"}, context=context()) == {"value": 1}


def test_devices_list_and_input_methods(api, services):
    sessions, _ = services
    assert api.call("test.tool", "devices.list", {}, context=context()) == {
        "devices": [{"id": "dev", "name": "Phone", "platform": "android"}]
    }
    assert api.call("test.tool", "device.tap", {"deviceId": "dev", "x": 0.5, "y": 0.25}, context=context()) == {}
    assert api.call(
        "test.tool",
        "device.swipe",
        {"deviceId": "dev", "x1": 0.1, "y1": 0.2, "x2": 0.8, "y2": 0.9},
        context=context(),
    ) == {}
    assert api.call(
        "test.tool",
        "device.swipe",
        {"deviceId": "dev", "x1": 0.1, "y1": 0.2, "x2": 0.8, "y2": 0.9, "durationMs": 250},
        context=context(),
    ) == {}
    assert api.call("test.tool", "device.press", {"deviceId": "dev", "key": "back"}, context=context()) == {}
    assert api.call("test.tool", "device.text", {"deviceId": "dev", "text": "hi"}, context=context()) == {}
    assert api.call("test.tool", "device.launch", {"deviceId": "dev", "appId": "pkg.app"}, context=context()) == {}
    assert api.call("test.tool", "device.stop", {"deviceId": "dev", "appId": "pkg.app"}, context=context()) == {}
    session = sessions.sessions["dev"]
    assert session.actions == [
        ("tap", 0.5, 0.25),
        ("swipe", 0.1, 0.2, 0.8, 0.9, 0.3),
        ("swipe", 0.1, 0.2, 0.8, 0.9, 0.25),
        ("press", "back"),
        ("text", "hi"),
    ]
    assert session.controller.launched == ["pkg.app"]
    assert session.controller.stopped == ["pkg.app"]


@pytest.mark.parametrize(
    "method,payload",
    [
        ("device.tap", {"deviceId": "dev", "x": 1.1, "y": 0}),
        ("device.tap", {"deviceId": "dev", "x": 0, "y": -0.1}),
        ("device.swipe", {"deviceId": "dev", "x1": 0, "y1": 0, "x2": 1, "y2": 1, "durationMs": 0}),
        ("device.swipe", {"deviceId": "dev", "x1": 0, "y1": 0, "x2": 1, "y2": 1, "durationMs": 60001}),
        ("device.press", {"deviceId": "dev", "key": "not-a-key"}),
        ("device.text", {"deviceId": "dev", "text": 4}),
        ("device.text", {"deviceId": "dev", "text": "a" * 4097}),
        ("device.launch", {"deviceId": "dev", "appId": ""}),
        ("device.stop", {"deviceId": "dev", "appId": ""}),
        ("device.tap", {"deviceId": "dev", "x": 0.5, "y": 0.5, "extra": True}),
    ],
)
def test_device_parameter_and_context_validation(api, method, payload):
    assert error_code(lambda: api.call("test.tool", method, payload, context=context())) == INVALID_PARAMS
    assert error_code(lambda: api.call("test.tool", method, payload, context=context("other"))) == INVALID_PARAMS


def test_device_methods_reject_missing_context_or_unknown_device(api):
    assert error_code(lambda: api.call("test.tool", "device.tap", {"deviceId": "dev", "x": 0.5, "y": 0.5})) == INVALID_PARAMS
    assert error_code(lambda: api.call("test.tool", "device.tap", {"deviceId": "ghost", "x": 0.5, "y": 0.5}, context=context("ghost"))) == INVALID_PARAMS


def test_vision_methods_use_public_names_and_rename_image(api, services):
    _, vision = services
    methods = [
        ("vision.capture", {"deviceId": "dev"}),
        ("vision.detect", {"deviceId": "dev", "modelId": "m.pt", "regions": []}),
        ("vision.matchTemplates", {"deviceId": "dev", "regions": [], "templates": []}),
        ("vision.detectClassify", {"deviceId": "dev"}),
        ("vision.classify", {"deviceId": "dev"}),
    ]
    for method, payload in methods:
        result = api.call("test.tool", method, payload, context=context())
        assert result["image"] == "abc" and "imageBase64" not in result
    assert [name for name, _ in vision.calls] == ["capture", "detect", "matchTemplates", "detectClassify", "classify"]
    assert error_code(lambda: api.call("test.tool", "vision.capture", {"deviceId": "dev"}, context=context("other"))) == INVALID_PARAMS
    assert error_code(lambda: api.call("test.tool", "vision.chess", {"deviceId": "dev"}, context=context())) == METHOD_NOT_FOUND


def test_vision_errors_are_mapped(api, services):
    _, vision = services
    vision.raise_error = ValueError("Invalid detect parameters")
    assert error_code(lambda: api.call("test.tool", "vision.detect", {"deviceId": "dev"}, context=context())) == INVALID_PARAMS
    vision.raise_error = RuntimeError("Extension vision cancelled")
    assert error_code(lambda: api.call("test.tool", "vision.capture", {"deviceId": "dev"}, context=context())) == CANCELLED
    vision.raise_error = RuntimeError("Vision service is busy")
    assert error_code(lambda: api.call("test.tool", "vision.capture", {"deviceId": "dev"}, context=context())) == BUSY


def test_every_method_enforces_manifest_permission(tmp_path: Path, services):
    installed = Extensions(tmp_path / "installed")
    installed.install(package(tmp_path, manifest_updates={"permissions": []}))
    sessions, vision = services
    gateway = ExtensionApi(installed, sessions, vision, DeviceInputService(sessions))
    payloads = {
        "devices.list": {},
        "device.tap": {"deviceId": "dev", "x": 0.5, "y": 0.5},
        "device.swipe": {"deviceId": "dev", "x1": 0.1, "y1": 0.2, "x2": 0.8, "y2": 0.9},
        "device.press": {"deviceId": "dev", "key": "back"},
        "device.text": {"deviceId": "dev", "text": "hi"},
        "device.launch": {"deviceId": "dev", "appId": "pkg.app"},
        "device.stop": {"deviceId": "dev", "appId": "pkg.app"},
        "vision.capture": {"deviceId": "dev"},
        "vision.detect": {"deviceId": "dev", "modelId": "m.pt", "regions": []},
        "vision.matchTemplates": {"deviceId": "dev", "regions": [], "templates": []},
        "vision.detectClassify": {"deviceId": "dev", "locatorModel": "m.pt", "classifierModel": "c.pth"},
        "vision.classify": {"deviceId": "dev", "classifierModel": "c.pth", "boxes": []},
        "storage.get": {"key": "k"},
        "storage.set": {"key": "k", "value": 1},
    }
    from gamepilot.core.extensions.api import METHOD_PERMISSIONS

    assert set(payloads) == set(METHOD_PERMISSIONS)
    for method, payload in payloads.items():
        assert error_code(lambda payload=payload, method=method: gateway.call("test.tool", method, payload, context=context())) == PERMISSION_DENIED


def test_every_device_and_vision_method_rejects_context_mismatch(api):
    payloads = {
        "device.tap": {"deviceId": "dev", "x": 0.5, "y": 0.5},
        "device.swipe": {"deviceId": "dev", "x1": 0.1, "y1": 0.2, "x2": 0.8, "y2": 0.9},
        "device.press": {"deviceId": "dev", "key": "back"},
        "device.text": {"deviceId": "dev", "text": "hi"},
        "device.launch": {"deviceId": "dev", "appId": "pkg.app"},
        "device.stop": {"deviceId": "dev", "appId": "pkg.app"},
        "vision.capture": {"deviceId": "dev"},
        "vision.detect": {"deviceId": "dev", "modelId": "m.pt", "regions": []},
        "vision.matchTemplates": {"deviceId": "dev", "regions": [], "templates": []},
        "vision.detectClassify": {"deviceId": "dev", "locatorModel": "m.pt", "classifierModel": "c.pth"},
        "vision.classify": {"deviceId": "dev", "classifierModel": "c.pth", "boxes": []},
    }
    for method, payload in payloads.items():
        assert error_code(lambda payload=payload, method=method: api.call("test.tool", method, payload, context=context("other"))) == INVALID_PARAMS


def test_storage_is_isolated_and_rejects_invalid_input(tmp_path: Path, services):
    installed = Extensions(tmp_path / "installed")
    installed.install(package(tmp_path, manifest_updates={"permissions": ALL}))
    installed.install(package(tmp_path, ident="test.other", name="other.zip", manifest_updates={"permissions": ALL}))
    sessions, vision = services
    gateway = ExtensionApi(installed, sessions, vision, DeviceInputService(sessions))
    assert gateway.call("test.tool", "storage.get", {"key": "missing"}) == {"value": None}
    gateway.call("test.tool", "storage.set", {"key": "a.b-c_1", "value": {"x": 1}})
    gateway.call("test.other", "storage.set", {"key": "a.b-c_1", "value": 2})
    assert gateway.call("test.tool", "storage.get", {"key": "a.b-c_1"}) == {"value": {"x": 1}}
    assert gateway.call("test.other", "storage.get", {"key": "a.b-c_1"}) == {"value": 2}
    assert (tmp_path / "installed" / "test.tool" / "storage.json").exists()
    for payload in (
        {"key": "", "value": 1},
        {"key": "bad key", "value": 1},
        {"key": "a" * 129, "value": 1},
        {"key": "k", "value": object()},
    ):
        assert error_code(lambda payload=payload: gateway.call("test.tool", "storage.set", payload)) == INVALID_PARAMS
    assert error_code(lambda: gateway.call("test.tool", "storage.get", {"key": "k", "extra": 1})) == INVALID_PARAMS


def test_params_message_limit(api):
    with pytest.raises(ExtensionError) as raised:
        api.call("test.tool", "storage.set", {"key": "k", "value": "x" * (1024 * 1024)})
    assert raised.value.code == MESSAGE_TOO_LARGE


def test_cancelled_before_call_is_not_dispatched(api, services):
    _, vision = services
    cancel = threading.Event()
    cancel.set()
    assert error_code(lambda: api.call("test.tool", "vision.capture", {"deviceId": "dev"}, context=context(), cancel=cancel)) == CANCELLED
    assert vision.calls == []


def test_timeout_sets_cancel_and_returns_timeout(api, services):
    _, vision = services
    vision.block = threading.Event()
    cancel = threading.Event()
    try:
        assert error_code(lambda: api.call("test.tool", "vision.capture", {"deviceId": "dev"}, context=context(), cancel=cancel, timeout_ms=30)) == TIMEOUT
        assert cancel.is_set()
    finally:
        vision.block.set()


def test_concurrency_limit_returns_busy(api, services):
    _, vision = services
    vision.block = threading.Event()
    results = []
    lock = threading.Lock()

    def run():
        try:
            api.call("test.tool", "vision.capture", {"deviceId": "dev"}, context=context(), timeout_ms=5000)
            value = "ok"
        except ExtensionError as exc:
            value = exc.code
        with lock:
            results.append(value)

    try:
        threads = [threading.Thread(target=run) for _ in range(4)]
        for thread in threads:
            thread.start()
        assert vision.entered.wait(2)
        assert error_code(lambda: api.call("test.tool", "vision.capture", {"deviceId": "dev"}, context=context(), timeout_ms=100)) == BUSY
        vision.block.set()
        for thread in threads:
            thread.join(3)
            assert not thread.is_alive()
        assert results == ["ok"] * 4
    finally:
        vision.block.set()
