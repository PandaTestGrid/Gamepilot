from __future__ import annotations

import pytest

from gamepilot.rpc import extensions


class Server:
    def __init__(self):
        self.handlers = {}

    def method(self, name):
        def decorate(handler):
            self.handlers[name] = handler
            return handler

        return decorate


def test_vision_rpc_exact_surface_and_provider_injection(monkeypatch):
    class Manager:
        def configure_perf(self, provider):
            self.perf = provider

        def configure_vision(self, provider):
            self.provider = provider

        def vision(self, ident, method, payload, cancel):
            assert not cancel.is_set()
            return {"id": ident, "method": method, "payload": payload}

    manager = Manager()
    monkeypatch.setattr(extensions, "EXTENSIONS", manager)
    server = Server()
    provider = object()
    extensions.register(server, provider)
    assert manager.provider is provider
    call = server.handlers["extension.call"]
    for method in (
        "vision.models",
        "vision.devices",
        "vision.capture",
        "vision.detect",
        "vision.matchTemplates",
        "vision.gomoku",
        "vision.go",
    ):
        assert call({"id": "tool", "method": method, "params": {}})["method"] == method
    for method in ("vision.click", "device.screenshot", "yolo.set_model", "vision.readFile"):
        with pytest.raises(ValueError):
            call({"id": "tool", "method": method, "params": {}})
