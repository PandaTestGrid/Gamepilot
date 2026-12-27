"""AI-authored Python extensions install and execute without an engine restart."""

from __future__ import annotations

from io import BytesIO
from pathlib import Path
from types import SimpleNamespace

import pytest

from gamepilot.core.extensions.authoring import create_python_extension
from gamepilot.core.extensions.manager import Extensions
from gamepilot.rpc.stdio import RpcServer


def make_manager(tmp_path: Path) -> Extensions:
    server = RpcServer(BytesIO(), BytesIO())
    server._handlers.clear()
    manager = Extensions(tmp_path / "extensions")
    manager.bind(server, sessions={})
    return manager


def test_create_install_enable_and_run_immediately(tmp_path: Path) -> None:
    manager = make_manager(tmp_path)
    try:
        created = create_python_extension(
            manager,
            {
                "id": "personal.echo",
                "name": "Echo",
                "description": "Echo args and keep a counter",
                "commands": [
                    {
                        "id": "echo",
                        "title": "回显",
                        "code": (
                            "n = int(ctx.storage_get('n') or 0) + 1\n"
                            "ctx.storage_set('n', n)\n"
                            "return {'n': n, 'args': args, 'devices': ctx.devices()}"
                        ),
                    }
                ],
            },
        )
        assert created["enabled"] is True and created["installed"] is True
        assert created["commands"] == [{"id": "echo", "title": "回显"}]
        listed = manager.list()["extensions"]
        assert [(item["id"], item["enabled"]) for item in listed] == [("personal.echo", True)]
        assert listed[0]["commands"] == [{"id": "echo", "title": "回显"}]

        assert manager.command("personal.echo", "echo", {"x": 1}) == {
            "n": 1,
            "args": {"x": 1},
            "devices": [],
        }
        assert manager.command("personal.echo", "echo", {"x": 2})["n"] == 2
    finally:
        manager.shutdown()


def test_created_panel_can_render_and_execute_an_action(tmp_path: Path) -> None:
    manager = make_manager(tmp_path)
    try:
        created = create_python_extension(
            manager,
            {
                "id": "personal.panel",
                "name": "Panel",
                "commands": [{"id": "add", "title": "加一", "code": "return args['value'] + 1"}],
                "view": {
                    "title": "计数",
                    "render": "return {'ui': {'type': 'text', 'text': str(state or 0)}, 'state': state}",
                    "action": "return run_command(ctx, 'add', {'value': state or 0})",
                },
            },
        )
        assert created["views"] == [{"id": "main", "title": "计数"}]
        assert manager.list()["extensions"][0]["views"] == created["views"]
        assert manager.view("personal.panel", "main")["ui"]["text"] == "0"
        assert manager.action("personal.panel", "main", "increment")["ui"]["text"] == "1"
    finally:
        manager.shutdown()


def test_panel_first_action_imports_native_modules_then_calls_host(tmp_path: Path) -> None:
    manager = Extensions(tmp_path / "extensions")
    manager.bind(
        RpcServer(BytesIO(), BytesIO()),
        sessions=SimpleNamespace(sessions={"android:test": None}),
        vision=SimpleNamespace(capture=lambda params: {"imageBase64": "A" * 150_000, "device": params["deviceId"]}),
    )
    try:
        create_python_extension(
            manager,
            {
                "id": "personal.capture",
                "name": "Capture",
                "view": {
                    "title": "截图",
                    "render": "return {'ui': {'type': 'text', 'text': str(state or 'ready')}, 'state': state}",
                    "action": (
                        "import numpy as np, cv2\n"
                        "frame = ctx.capture(ctx.devices()[0]['id'])\n"
                        "return [frame['device'], len(frame['imageBase64']), (state or [0])[-1] + 1]"
                    ),
                },
            },
        )
        state = manager.view("personal.capture", "main")["state"]
        for attempt in (1, 2):
            state = manager.action("personal.capture", "main", "capture", state=state)["state"]
            assert state == ["android:test", 150_000, attempt]
    finally:
        manager.shutdown()


def test_authoring_accepts_view_only_but_rejects_bad_view_code(tmp_path: Path) -> None:
    manager = make_manager(tmp_path)
    try:
        spec = {"id": "personal.panel", "name": "Panel"}
        with pytest.raises(ValueError, match="语法错误"):
            create_python_extension(manager, {**spec, "view": {"title": "面板", "render": "return )"}})
        assert manager.list()["extensions"] == []
        created = create_python_extension(
            manager,
            {**spec, "view": {"title": "面板", "render": "return {'ui': {'type': 'text', 'text': 'OK'}}"}},
        )
        assert created["commands"] == []
        assert manager.view("personal.panel", "main")["ui"]["text"] == "OK"
    finally:
        manager.shutdown()


def test_create_rejects_syntax_errors_and_bad_commands_without_installing(tmp_path: Path) -> None:
    manager = make_manager(tmp_path)
    try:
        with pytest.raises(ValueError, match="语法错误"):
            create_python_extension(
                manager,
                {
                    "id": "personal.broken",
                    "name": "Broken",
                    "commands": [{"id": "run", "title": "运行", "code": "if True print('x')"}],
                },
            )
        assert manager.list()["extensions"] == []

        for commands in (
            [],
            [
                {"id": "same", "title": "A", "code": "return 1"},
                {"id": "same", "title": "B", "code": "return 2"},
            ],
            [{"id": "bad id", "title": "A", "code": "return 1"}],
        ):
            with pytest.raises(ValueError):
                create_python_extension(
                    manager,
                    {"id": "personal.invalid", "name": "Invalid", "commands": commands},
                )
        assert manager.list()["extensions"] == []
    finally:
        manager.shutdown()


def test_create_updates_existing_plugin_and_re_enables_it(tmp_path: Path) -> None:
    manager = make_manager(tmp_path)
    try:
        spec = {
            "id": "personal.counter",
            "name": "Counter",
            "commands": [{"id": "next", "title": "下一个", "code": "return 1"}],
        }
        create_python_extension(manager, spec)
        manager.set_enabled("personal.counter", False)
        spec["commands"] = [{"id": "next", "title": "下一个", "code": "return 2"}]
        create_python_extension(manager, spec)
        assert manager.command("personal.counter", "next", {}) == 2
    finally:
        manager.shutdown()


def test_extension_create_rpc_registers_and_hot_loads(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    from gamepilot.rpc import extensions as rpc_extensions

    manager = make_manager(tmp_path)
    monkeypatch.setattr(rpc_extensions, "EXTENSIONS", manager)
    server = RpcServer(BytesIO(), BytesIO())
    server._handlers.clear()
    rpc_extensions.register(server)
    try:
        created = server._handlers["extension.create"](
            {
                "id": "personal.rpc_echo",
                "name": "RPC Echo",
                "commands": [{"id": "echo", "title": "回显", "code": "return args"}],
            }
        )
        assert created["enabled"] is True
        assert manager.command("personal.rpc_echo", "echo", {"ok": True}) == {"ok": True}
    finally:
        manager.shutdown()
