"""Application actions are validated, current-device only, and never destructive."""

from __future__ import annotations

import subprocess
import threading
from types import SimpleNamespace
from unittest.mock import Mock

import pytest

from gamepilot.core.action_exec import ActionCancelledError
from gamepilot.core.actions import ACTION_LABELS, ACTION_TYPES, Action
from gamepilot.core.app_action import perform_app_action
from gamepilot.core.flow.flow_engine import FlowEngine
from gamepilot.core.flow.flow_model import STEP_KINDS, validate_flow
from gamepilot.core.frame import Frame
from gamepilot.core.graph import Edge, Graph
from gamepilot.core.state_machine import Engine
from gamepilot.devices import android_app_control
from gamepilot.devices.android import AndroidController
from gamepilot.devices.ios import IosController
from gamepilot.devices.synthetic_test import SyntheticController


def spec(operation="launch", identifier="com.example.game"):
    return {"type": "app", "operation": operation, "identifier": identifier}


def flow(params):
    return {
        "steps": [
            {"id": "start", "type": "manual"},
            {"id": "app", "type": "app", "params": params},
        ]
    }


@pytest.mark.parametrize("operation", ["launch", "stop", "restart"])
def test_contract_roundtrip(operation):
    raw = spec(operation)
    assert Action.parse(raw).to_dict() == raw
    assert "com.example.game" in Action.parse(raw).describe()
    assert "app" in ACTION_TYPES and "app" in STEP_KINDS
    assert ACTION_LABELS["app"] == "应用"
    assert validate_flow(flow({k: v for k, v in raw.items() if k != "type"}), set())


@pytest.mark.parametrize("operation", [None, True, 1, "", "Launch", " launch", "clear", "uninstall", [], {}])
def test_invalid_operation(operation):
    with pytest.raises(ValueError, match="operation"):
        Action.parse(spec(operation))


@pytest.mark.parametrize(
    "identifier",
    [
        None,
        True,
        1,
        [],
        {},
        "",
        "com",
        "com..game",
        ".com.game",
        "com.game.",
        "com.game;id",
        "com.game\n",
        " com.game",
        "com.game/Activity",
        "?com.game",
        "+com.game",
        "com.*",
        "com.$game",
        "com." + "a" * 252,
    ],
)
def test_invalid_identifier(identifier):
    with pytest.raises(ValueError, match="identifier"):
        Action.parse(spec(identifier=identifier))
    with pytest.raises(ValueError):
        validate_flow(flow({"operation": "launch", "identifier": identifier}), set(), strict=True)


def test_bundle_hyphens_accepted_but_android_rejects():
    identifier = "com.example.my-game"
    Action.parse(spec(identifier=identifier))
    controller = Mock()
    with pytest.raises(ValueError, match="包名"):
        android_app_control.launch_app(controller, identifier)
    controller._require_control.assert_not_called()


def test_restart_order_failure_and_cancellation():
    controller = Mock()
    perform_app_action(controller, "restart", "com.example.game")
    assert [call[0] for call in controller.mock_calls] == ["stop_app", "launch_app"]
    controller.reset_mock()
    controller.stop_app.side_effect = RuntimeError("stop failed")
    with pytest.raises(RuntimeError, match="stop failed"):
        perform_app_action(controller, "restart", "com.example.game")
    controller.launch_app.assert_not_called()
    cancelled = threading.Event()
    controller.stop_app.side_effect = lambda _: cancelled.set()
    with pytest.raises(ActionCancelledError):
        perform_app_action(controller, "restart", "com.example.game", cancel_event=cancelled)
    controller.launch_app.assert_not_called()


def test_android_current_scrcpy_and_checked_force_stop(monkeypatch):
    channel = SimpleNamespace(alive=True, adb_path="custom-adb", start_application=Mock())
    controller = AndroidController("Android:///test")
    controller.serial = "current-serial"
    controller._connected = True
    controller._scrcpy = channel
    commands = []

    def run(command, **kwargs):
        commands.append((command, kwargs))
        return subprocess.CompletedProcess(command, 0, "", "")

    monkeypatch.setattr(android_app_control, "run_capture", run)
    controller.launch_app("com.example.game")
    channel.start_application.assert_called_once_with("com.example.game")
    assert not commands
    controller.stop_app("com.example.game")
    assert commands == [
        (["custom-adb", "-s", "current-serial", "shell", "am", "force-stop", "com.example.game"], {"timeout": 15})
    ]
    channel.alive = False
    with pytest.raises(RuntimeError, match="未就绪"):
        controller.launch_app("com.example.game")


@pytest.mark.parametrize(
    "result",
    [
        subprocess.CompletedProcess([], 1, "", "permission denied"),
        subprocess.CompletedProcess([], 0, "Error: denied", ""),
    ],
)
def test_android_stop_error_never_launches(monkeypatch, result):
    channel = SimpleNamespace(alive=True, adb_path="adb", start_application=Mock())
    controller = AndroidController("Android:///test")
    controller.serial, controller._connected, controller._scrcpy = "serial", True, channel
    monkeypatch.setattr(android_app_control, "run_capture", lambda *a, **kw: result)
    with pytest.raises(RuntimeError):
        perform_app_action(controller, "restart", "com.example.game")
    channel.start_application.assert_not_called()


def test_ios_is_explicitly_unsupported_without_wda_or_commands():
    # No constructor/connection, tunnel, subprocess, HID or actual device call.
    controller = object.__new__(IosController)
    for operation in ("launch", "stop", "restart"):
        with pytest.raises(NotImplementedError, match=r"IosController.*未实现应用生命周期"):
            perform_app_action(controller, operation, "com.example.game")


def test_flow_and_legacy_execute_app_without_target_resolution():
    controller = Mock()
    for engine in (FlowEngine(Graph.empty(""), controller), Engine(Graph.empty(""), controller)):
        if isinstance(engine, FlowEngine):
            assert "启动应用" in engine.perform(spec())
        else:
            engine._execute(Edge(id="e", when="", action=spec()))
        assert engine.stats["actions"] == 1
    assert controller.launch_app.call_count == 2


def test_flow_runner_advances_and_emits_finished(tmp_path):
    graph = Graph.from_dict(
        {
            "version": 1,
            "nodes": [],
            "edges": [],
            "recognizers": {},
            "defaults": {"step_interval_ms": 0},
            "flow": flow({"operation": "restart", "identifier": "com.example.game"}),
        },
        str(tmp_path),
        str(tmp_path / "graph.json"),
    )
    controller = Mock()
    engine = FlowEngine(graph, controller)
    engine.start()
    for index in range(1, 10):
        engine.tick(Frame(image=None, size=(1, 1), index=index))
        if engine.result != "running":
            break
    assert engine.result == "success"
    controller.stop_app.assert_called_once_with("com.example.game")
    controller.launch_app.assert_called_once_with("com.example.game")
    events = engine.trace.recent_events()
    assert any(event["type"] == "action_executed" for event in events)
    assert any(event["type"] == "step_finished" for event in events)
    assert engine.stats["actions"] == 1


def test_unsupported_flow_reports_failure_not_success():
    engine = FlowEngine(Graph.empty(""), SyntheticController())
    ok, message = engine._perform_step("app", "app", {"operation": "launch", "identifier": "com.example.game"})
    assert not ok and "不支持启动应用" in message
    assert engine.stats["actions"] == 0
    assert engine.stats["failed"] == 1
