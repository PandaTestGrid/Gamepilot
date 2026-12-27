"""End-to-end tests for the refactored extension platform."""

from __future__ import annotations

import hashlib
import json
import time
import zipfile
from pathlib import Path
from typing import Any

import pytest

from gamepilot.core.extensions.manager import Extensions
from gamepilot.core.extensions.ui import validate_ui


class FakeServer:
    def __init__(self) -> None:
        self._handlers: dict[str, Any] = {}
        self.listeners: list[Any] = []
        self.notifications: list[tuple[str, dict[str, Any]]] = []

    def method(self, name: str):
        def wrapper(fn):
            self._handlers[name] = fn
            return fn

        return wrapper

    @property
    def handlers(self) -> dict[str, Any]:
        return self._handlers

    def add_notify_listener(self, listener) -> None:
        self.listeners.append(listener)

    def remove_notify_listener(self, listener) -> None:
        if listener in self.listeners:
            self.listeners.remove(listener)

    def notify(self, method: str, params: dict[str, Any]) -> None:
        self.notifications.append((method, params))
        for listener in list(self.listeners):
            listener(method, params)

    def dispatch_internal(self, method: str, params: dict[str, Any]) -> Any:
        handler = self._handlers.get(method)
        if handler is None:
            raise LookupError(f"未知方法: {method}")
        return handler(params)


BACKEND = '''
from gamepilot_extension import Extension

ext = Extension()

@ext.command("hello")
def hello(ctx, args):
    count = int(ctx.storage_get("count") or 0) + 1
    ctx.storage_set("count", count)
    return {"devices": ctx.devices(), "pong": ctx.engine("engine.ping")["pong"], "count": count, "args": args}

@ext.command("blocked")
def blocked(ctx, args):
    try:
        ctx.engine("extension.install", {"source": "x"})
    except Exception as error:
        return {"code": getattr(error, "code", None), "message": str(error)}
    return {"unexpected": True}

@ext.view("main")
def main_view(ctx, state):
    count = int(ctx.storage_get("count") or 0)
    return {
        "ui": {
            "type": "stack",
            "children": [
                {"type": "text", "text": f"count={count}"},
                {"type": "button", "label": "加一", "action": "inc"},
                {"type": "form", "action": "set", "fields": [{"name": "value", "label": "值", "kind": "text"}]},
            ],
        },
        "state": state,
    }

@ext.view_action("main")
def main_action(ctx, action, values, state):
    if action == "inc":
        ctx.storage_set("count", int(ctx.storage_get("count") or 0) + 1)
    if action == "set":
        ctx.storage_set("last", values.get("value"))
    return state

@ext.rpc("echo")
def echo(ctx, params):
    return {"echo": params}

if __name__ == "__main__":
    ext.run()
'''


def _package(root: Path, *, manifest_overrides: dict[str, Any] | None = None) -> Path:
    files = {"backend.py": BACKEND.encode("utf-8")}
    manifest: dict[str, Any] = {
        "manifestVersion": 2,
        "apiVersion": 1,
        "id": "example.hello",
        "name": "Hello",
        "version": "1.0.0",
        "engines": {"gamepilot": ">=0.1.0"},
        "platforms": ["windows-x64", "macos-arm64", "macos-x64", "linux-x64"],
        "runtime": {"type": "python", "entry": "backend.py"},
        "contributes": {
            "commands": [{"id": "hello", "title": "打招呼"}, {"id": "blocked", "title": "测试拦截"}],
            "views": [{"id": "main", "title": "Hello"}],
        },
        "activationEvents": ["onStartup"],
        "checksums": {name: hashlib.sha256(data).hexdigest() for name, data in files.items()},
    }
    if manifest_overrides:
        manifest.update(manifest_overrides)
    manifest_bytes = json.dumps(manifest, ensure_ascii=False).encode("utf-8")
    archive = root / "hello.zip"
    with zipfile.ZipFile(archive, "w") as zf:
        zf.writestr("extension.json", manifest_bytes)
        for name, data in files.items():
            zf.writestr(name, data)
    return archive


def _manager(tmp_path: Path) -> tuple[Extensions, FakeServer, Path]:
    server = FakeServer()

    @server.method("engine.ping")
    def ping(_params: dict[str, Any]) -> dict[str, Any]:
        return {"pong": True}

    @server.method("extension.install")
    def blocked(_params: dict[str, Any]) -> dict[str, Any]:
        return {"should": "not be reachable"}

    manager = Extensions(tmp_path / "extensions")
    manager.bind(server)
    archive = _package(tmp_path)
    manager.install(archive)
    return manager, server, archive


def test_install_command_view_action_rpc_and_remove(tmp_path: Path) -> None:
    manager, _server, _archive = _manager(tmp_path)
    try:
        listed = manager.list()["extensions"]
        assert listed[0]["id"] == "example.hello"
        assert listed[0]["commands"] == [
            {"id": "hello", "title": "打招呼"},
            {"id": "blocked", "title": "测试拦截"},
        ]
        assert listed[0]["views"] == [{"id": "main", "title": "Hello"}]

        result = manager.command("example.hello", "hello", {"x": 1})
        assert result["pong"] is True
        assert result["devices"] == []
        assert result["count"] == 1
        assert result["args"] == {"x": 1}

        view = manager.view("example.hello", "main")
        assert view["view"] == {"id": "main", "title": "Hello"}
        assert view["ui"]["type"] == "stack"
        assert view["state"] is None

        after = manager.action("example.hello", "main", "inc")
        assert after["ui"]["children"][0]["text"] == "count=2"
        assert manager.invoke("example.hello", "echo", {"a": 2}) == {"echo": {"a": 2}}

        blocked = manager.command("example.hello", "blocked", {})
        assert blocked["code"] == -32602
        assert "reserved" in blocked["message"]
        manager.set_enabled("example.hello", False)
        with pytest.raises(PermissionError):
            manager.command("example.hello", "hello", {})
        manager.set_enabled("example.hello", True)
        assert manager.command("example.hello", "hello", {})["count"] == 3
        manager.remove("example.hello")
        assert manager.list()["extensions"] == []
    finally:
        manager.shutdown()


def test_manifest_v2_rejects_legacy_fields_and_bad_ui(tmp_path: Path) -> None:
    from gamepilot.core.extensions.archive import parse_manifest

    with pytest.raises(ValueError):
        parse_manifest(
            json.dumps(
                {
                    "manifestVersion": 1,
                    "apiVersion": 1,
                    "id": "legacy",
                    "name": "Legacy",
                    "version": "1.0.0",
                    "engines": {"gamepilot": ">=0.1.0"},
                    "platforms": ["windows-x64"],
                    "permissions": [],
                    "checksums": {},
                }
            ).encode("utf-8")
        )
    with pytest.raises(ValueError):
        validate_ui({"type": "stack", "children": [{"type": "button", "label": "x"}]})
    with pytest.raises(ValueError):
        validate_ui({"type": "unknown"})
    assert validate_ui({"type": "text", "text": "ok"}) == {"type": "text", "text": "ok"}


def test_ui_accepts_native_sections_and_button_emphasis_but_not_custom_skin() -> None:
    button = {"type": "button", "label": "刷新", "action": "refresh", "variant": "primary"}
    section = {"type": "section", "title": "画面状态", "children": [button]}
    assert validate_ui(section) == section
    with pytest.raises(ValueError, match="section title"):
        validate_ui({**section, "title": ""})
    with pytest.raises(ValueError, match="button variant"):
        validate_ui({**button, "variant": "red"})
    with pytest.raises(ValueError, match="Invalid UI button"):
        validate_ui({**button, "style": {"color": "red"}})


def test_ui_state_over_limit_reports_size_and_limit() -> None:
    from gamepilot.core.extensions.ui import MAX_STATE_BYTES, validate_state

    assert validate_state({"ok": True}) == {"ok": True}
    with pytest.raises(ValueError, match=rf"UI state too large: \d+ > {MAX_STATE_BYTES} bytes"):
        validate_state({"image": "x" * MAX_STATE_BYTES})


def test_ui_form_uses_kind_and_field_errors_name_the_bad_key() -> None:
    form = {
        "type": "form",
        "action": "rename",
        "submitLabel": "保存",
        "fields": [
            {"name": "name", "label": "轨迹名称", "kind": "text", "value": "轨迹 1"},
            {"name": "speed", "label": "速度", "kind": "select", "options": [{"label": "快", "value": "fast"}]},
        ],
    }
    assert validate_ui(form) == form
    wrong_key = {**form, "fields": [{"name": "name", "label": "名称", "type": "text"}]}
    with pytest.raises(ValueError, match=r"unknown key\(s\) type; field uses name, label, kind"):
        validate_ui(wrong_key)
    missing_kind = {**form, "fields": [{"name": "name", "label": "名称"}]}
    with pytest.raises(ValueError, match=r"missing key\(s\) kind"):
        validate_ui(missing_kind)
    wrong_kind = {**form, "fields": [{"name": "name", "label": "名称", "kind": "string"}]}
    with pytest.raises(ValueError, match=r"Invalid UI form field kind: 'string'; expected text, number, select"):
        validate_ui(wrong_kind)


def test_extension_receives_subscribed_events(tmp_path: Path) -> None:
    backend = '''
from gamepilot_extension import Extension

ext = Extension()

@ext.rpc("subscribe")
def subscribe(ctx, params):
    ctx.subscribe(["engine.event"])
    return {}

@ext.rpc("events")
def events_handler(ctx, params):
    return {"seen": ctx.storage_get("seen") or []}

@ext.on_event
def on_event(ctx, method, params):
    seen = list(ctx.storage_get("seen") or [])
    seen.append({"method": method, "params": params})
    ctx.storage_set("seen", seen)

if __name__ == "__main__":
    ext.run()
'''
    files = {"backend.py": backend.encode("utf-8")}
    manifest = {
        "manifestVersion": 2,
        "apiVersion": 1,
        "id": "example.events",
        "name": "Events",
        "version": "1.0.0",
        "engines": {"gamepilot": ">=0.1.0"},
        "platforms": ["windows-x64", "macos-arm64", "macos-x64", "linux-x64"],
        "runtime": {"type": "python", "entry": "backend.py"},
        "checksums": {name: hashlib.sha256(data).hexdigest() for name, data in files.items()},
    }
    archive = tmp_path / "events.zip"
    with zipfile.ZipFile(archive, "w") as zf:
        zf.writestr("extension.json", json.dumps(manifest).encode("utf-8"))
        for name, data in files.items():
            zf.writestr(name, data)
    server = FakeServer()
    manager = Extensions(tmp_path / "extensions")
    manager.bind(server)
    manager.install(archive)
    try:
        manager.invoke("example.events", "subscribe", {})
        server.notify("engine.event", {"type": "demo"})
        for _ in range(100):
            seen = manager.invoke("example.events", "events", {})["seen"]
            if seen:
                break
            time.sleep(0.05)
        assert seen == [{"method": "engine.event", "params": {"type": "demo"}}]
    finally:
        manager.shutdown()


def test_rpc_routes_expose_command_view_action_and_invoke(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    from gamepilot.rpc import extensions as rpc_extensions

    manager = Extensions(tmp_path / "extensions")
    manager.install(_package(tmp_path))
    server = FakeServer()

    @server.method("engine.ping")
    def ping(_params: dict[str, Any]) -> dict[str, Any]:
        return {"pong": True}

    monkeypatch.setattr(rpc_extensions, "EXTENSIONS", manager)
    rpc_extensions.register(server, None)
    try:
        assert server.handlers["extension.list"]({})["extensions"][0]["id"] == "example.hello"
        command = server.handlers["extension.command"]({"id": "example.hello", "command": "hello", "args": {}})
        assert command["result"]["pong"] is True
        view = server.handlers["extension.view"]({"id": "example.hello", "view": "main"})
        assert view["ui"]["type"] == "stack"
        action = server.handlers["extension.action"](
            {"id": "example.hello", "view": "main", "action": "inc", "state": view["state"]}
        )
        assert action["ui"]["children"][0]["text"] == "count=2"
        invoked = server.handlers["extension.invoke"](
            {"id": "example.hello", "method": "echo", "params": {"a": 1}}
        )
        assert invoked == {"result": {"echo": {"a": 1}}}
        assert server.handlers["extension.enable"]({"id": "example.hello", "enabled": False}) == {
            "id": "example.hello",
            "enabled": False,
        }
        with pytest.raises(PermissionError):
            server.handlers["extension.view"]({"id": "example.hello", "view": "main"})
        assert server.handlers["extension.remove"]({"id": "example.hello"})["installed"] is False
    finally:
        manager.shutdown()


def test_web_view_serves_self_contained_html_without_runtime_render(tmp_path: Path) -> None:
    files = {
        "backend.py": b"from gamepilot_extension import Extension\next = Extension()\next.run()\n",
        "ui/index.html": b"<!doctype html><html><head></head><body><div id='root'></div></body></html>",
    }
    manifest = {
        "manifestVersion": 2,
        "apiVersion": 1,
        "id": "example.web",
        "name": "Web",
        "version": "1.0.0",
        "engines": {"gamepilot": ">=0.1.0"},
        "platforms": ["windows-x64", "macos-arm64", "macos-x64", "linux-x64"],
        "runtime": {"type": "python", "entry": "backend.py"},
        "contributes": {"views": [{"id": "main", "title": "Web", "kind": "web", "entry": "ui/index.html"}]},
        "checksums": {name: hashlib.sha256(data).hexdigest() for name, data in files.items()},
    }
    archive = tmp_path / "web.zip"
    with zipfile.ZipFile(archive, "w") as zf:
        zf.writestr("extension.json", json.dumps(manifest).encode("utf-8"))
        for name, data in files.items():
            zf.writestr(name, data)
    manager = Extensions(tmp_path / "extensions")
    manager.bind(FakeServer())
    manager.install(archive)
    try:
        view = manager.view("example.web", "main")
        assert view["kind"] == "web"
        assert "<div id='root'></div>" in view["html"]
        with pytest.raises(Exception, match="Web views"):
            manager.action("example.web", "main", "anything")
    finally:
        manager.shutdown()
