"""Model component RPC wiring and async installation behavior."""
from __future__ import annotations

import threading

import pytest

from gamepilot.rpc import model_components


class Server:
    def __init__(self):
        self.handlers = {}
        self.events = []
        self.ready = threading.Event()

    def method(self, name):
        def decorate(fn):
            self.handlers[name] = fn
            return fn
        return decorate

    def notify(self, method, payload):
        self.events.append((method, payload))
        if payload["state"] in {"ready", "error"}:
            self.ready.set()


@pytest.fixture
def rpc(monkeypatch):
    class Manager:
        def __init__(self):
            self.removed = []
            self.stopped = []
            self.fail = False

        def list(self):
            return {"components": [], "root": "test"}

        def install(self, source, callback=None):
            if self.fail:
                raise ValueError("Bad archive")
            callback({"state": "installing", "stage": "校验", "progress": 50})

        def remove(self, component):
            self.removed.append(component)

        def stop(self, component):
            self.stopped.append(component)

    manager = Manager()
    monkeypatch.setattr(model_components, "MODEL_COMPONENTS", manager)
    server = Server()
    model_components.register(server)
    return server, manager


def test_management(rpc):
    server, manager = rpc
    assert server.handlers["modelComponent.list"]({}) == {"components": [], "root": "test"}
    assert server.handlers["modelComponent.remove"]({"id": "foo"}) == {"removed": True}
    assert server.handlers["modelComponent.stop"]({"id": "foo"}) == {"stopped": True}
    assert manager.removed == ["foo"]
    assert manager.stopped == ["foo"]
    with pytest.raises(ValueError):
        server.handlers["modelComponent.install"]({})


def test_install_notifications(rpc):
    server, _ = rpc
    assert server.handlers["modelComponent.install"]({"source": "test.zip"}) == {"accepted": True}
    assert server.ready.wait(2)
    assert server.events[-1][0] == "modelComponent.progress"
    assert server.events[-1][1]["state"] == "ready"


def test_install_error_notification(rpc):
    server, manager = rpc
    manager.fail = True
    server.handlers["modelComponent.install"]({"source": "test.zip"})
    assert server.ready.wait(2)
    assert server.events[-1][1]["error"] == "Bad archive"
