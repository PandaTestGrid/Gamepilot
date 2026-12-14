"""Extension SDK RPC routes cannot escape the declared capability surface."""
from __future__ import annotations

import threading

import pytest

from gamepilot.rpc import extensions


class Server:
    def __init__(self):
        self.handlers = {}
        self.events = []
        self.done = threading.Event()

    def method(self, name):
        def decorate(fn):
            self.handlers[name] = fn
            return fn
        return decorate

    def notify(self, method, payload):
        self.events.append((method, payload))
        if payload["state"] in {"ready", "error"}:
            self.done.set()


@pytest.fixture
def rpc(monkeypatch):
    class Manager:
        def __init__(self):
            self.calls = []
            self.value = {}

        def list(self):
            return {"extensions": [], "root": "test"}

        def install(self, source, callback=None):
            callback({"state": "installing", "stage": "validate", "progress": 0})

        def remove(self, ident):
            self.calls.append(("remove", ident))

        def set_enabled(self, ident, enabled):
            self.calls.append(("enable", ident, enabled))

        def rollback(self, ident):
            self.calls.append(("rollback", ident))
            return {"id": ident, "version": "1.0"}

        def read_panel(self, ident, panel):
            return {"html": "<main>test</main>"}

        def infer(self, ident, value, timeout, cancel):
            self.calls.append(("infer", ident, value, timeout))
            return {"result": [3]}

        def get_config(self, ident):
            return self.value

        def set_config(self, ident, value):
            self.value = value

        def configure_perf(self, _service):
            pass

    manager = Manager()
    monkeypatch.setattr(extensions, "EXTENSIONS", manager)
    server = Server()
    extensions.register(server)
    return server, manager


def test_sdk_methods(rpc):
    server, manager = rpc
    call = server.handlers["extension.call"]
    assert call({"id": "demo", "method": "model.infer", "params": {"input": {}}}) == {"result": [3]}
    assert manager.calls == [("infer", "demo", {}, 10000)]
    assert call({"id": "demo", "method": "storage.set", "params": {"value": {"a": 1}}}) == {"saved": True}
    assert call({"id": "demo", "method": "storage.get"}) == {"value": {"a": 1}}


@pytest.mark.parametrize("method,payload", [
    ("device.input", {}), ("engine.shutdown", {}), ("model.infer", {"input": []}),
    ("model.infer", {"input": {}, "timeout_ms": True}), ("model.infer", {"input": {}, "timeout_ms": 60001}),
    ("storage.set", {"value": "x" * (1024 * 1024)}),
])
def test_reject_invalid_sdk(rpc, method, payload):
    server, _ = rpc
    with pytest.raises(ValueError):
        server.handlers["extension.call"]({"id": "demo", "method": method, "params": payload})


def test_management_and_async_install(rpc):
    server, _manager = rpc
    assert server.handlers["extension.list"]({})["extensions"] == []
    assert server.handlers["extension.panel"]({"id": "demo", "panel": "main"})["html"]
    assert server.handlers["extension.enable"]({"id": "demo", "enabled": False}) == {"enabled": False}
    with pytest.raises(ValueError):
        server.handlers["extension.enable"]({"id": "demo", "enabled": "yes"})
    assert server.handlers["extension.remove"]({"id": "demo"}) == {"removed": True}
    assert server.handlers["extension.rollback"]({"id": "demo"}) == {"id": "demo", "version": "1.0"}
    assert server.handlers["extension.install"]({"source": "demo.zip"}) == {"accepted": True}
    assert server.done.wait(2)
    assert server.events[-1][0] == "extension.progress"
    assert server.events[-1][1]["state"] == "ready"
