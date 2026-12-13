"""Policy navigation schema, cancellable serial dispatch and exact-run injection (no devices)."""
from __future__ import annotations

import contextlib
import copy
import threading
import time
from typing import Any

import pytest

from gamepilot.core.policy.policy_engine import Node, PolicyRunner, ReactiveSelector, Status
from gamepilot.core.policy.policy_execution import POLICY_ACTION_KINDS, PolicySkillExecutor, parse_action
from gamepilot.core.policy.policy_model import build_policy
from gamepilot.devices.synthetic_test import SyntheticController
from gamepilot.policy.policy import NODE_TYPES, normalize_policy, policy_errors


def locate() -> dict[str, Any]:
    return {"type": "nav_locate", "map_id": "a" * 32, "tracking": {"roi": [0, 0, 1, 1]}, "timeout_ms": 1000}


def move() -> dict[str, Any]:
    return {**locate(), "type": "nav_move_to", "waypoint_id": "saved-point",
            "joystick": {"center": [.2, .7], "radius": .1},
            "follow": {"steeringMode": "north-up"}, "calibrated": True}


def skill(config: dict[str, Any], node_id: str = "nav") -> dict[str, Any]:
    return {"type": "skill", "id": node_id, "params": {"action": config}}


def wait_result(executor: PolicySkillExecutor, config: dict[str, Any], node: str = "nav") -> Status:
    deadline = time.monotonic() + 2
    while time.monotonic() < deadline:
        result = executor.run_node(config, {}, node)
        if result is not Status.RUNNING:
            return result
        time.sleep(.005)
    pytest.fail("worker failed to finish")


@pytest.mark.parametrize("factory", [locate, move])
def test_schema_copies_serialized_config(factory: Any) -> None:
    raw = factory()
    parsed = parse_action(raw)
    assert parsed.nav_config == raw
    raw["tracking"]["roi"][0] = .5
    assert parsed.nav_config["tracking"]["roi"][0] == 0
    assert parsed.target is None


@pytest.mark.parametrize("change", [
    {"map_id": "../escape"}, {"timeout_ms": True}, {"timeout_ms": 0},
    {"timeout_ms": 1.5}, {"timeout_ms": float("inf")}, {"tracking": None},
    {"tracking": {"roi": [0, 0, 0, 1]}}, {"target": "not-a-recognition-target"},
])
def test_locate_rejects_invalid_config(change: dict[str, Any]) -> None:
    with pytest.raises(ValueError):
        parse_action({**locate(), **change})


@pytest.mark.parametrize("change", [
    {"calibrated": False}, {"calibrated": "true"}, {"waypoint_id": ""},
    {"joystick": None}, {"follow": None}, {"margin": -1}, {"grid_size": True},
    {"follow": {"steeringMode": "camera-relative"}},
])
def test_move_rejects_invalid_config(change: dict[str, Any]) -> None:
    with pytest.raises(ValueError):
        parse_action({**move(), **change})


def test_required_fields_and_draft_compatibility() -> None:
    for key in move():
        raw = move()
        del raw[key]
        with pytest.raises(ValueError):
            parse_action(raw)
    incomplete = skill({"type": "nav_move_to"})
    assert normalize_policy(incomplete, runnable=False)["root"] == incomplete
    assert policy_errors(incomplete)
    assert not policy_errors(skill(move()))
    assert {"nav_locate", "nav_move_to"} <= set(POLICY_ACTION_KINDS)
    assert "nav_locate" not in NODE_TYPES
    assert parse_action({"type": "key", "name": "back"}).name == "back"


@pytest.mark.parametrize("failure", [False, True])
def test_handler_runs_once_without_lifetime_input_lock(failure: bool) -> None:
    calls = []

    @contextlib.contextmanager
    def guard():
        pytest.fail("navigation must acquire its own exact-run input guard")
        yield

    def handler(config: dict[str, Any], cancel: threading.Event) -> None:
        calls.append((config, cancel))
        if failure:
            raise RuntimeError("navigation failed")

    executor = PolicySkillExecutor(SyntheticController(), {}, input_guard=guard, navigation_handler=handler)
    raw = move()
    try:
        result = wait_result(executor, raw)
        assert result is (Status.FAILURE if failure else Status.SUCCESS)
        assert len(calls) == 1
        assert calls[0][0] == raw
        if failure:
            assert executor.last_error == "navigation failed"
    finally:
        assert executor.close()


def test_missing_handler_fails_closed() -> None:
    executor = PolicySkillExecutor(SyntheticController(), {})
    try:
        assert wait_result(executor, locate()) is Status.FAILURE
        assert "处理器未配置" in executor.last_error
    finally:
        assert executor.close()


def test_cancel_keeps_serial_gate_until_cleanup_finishes() -> None:
    started, cancelled, release = threading.Event(), threading.Event(), threading.Event()
    calls = []

    def handler(config: dict[str, Any], cancel: threading.Event) -> None:
        calls.append(config)
        started.set()
        assert cancel.wait(2)
        cancelled.set()
        assert release.wait(2)

    executor = PolicySkillExecutor(SyntheticController(), {}, navigation_handler=handler)
    raw = locate()
    try:
        assert executor.run_node(raw, {}, "nav") is Status.RUNNING
        assert started.wait(1)
        executor.cancel("nav")
        assert cancelled.wait(1)
        assert executor.run_node(copy.deepcopy(raw), {}, "next") is Status.RUNNING
        assert len(calls) == 1
        release.set()
        assert wait_result(executor, raw) is Status.FAILURE
        assert executor.last_error == "动作已取消"
    finally:
        release.set()
        assert executor.close()


def test_timeout_halts_nav_and_joins_worker() -> None:
    started, cancelled = threading.Event(), threading.Event()

    def handler(config: dict[str, Any], cancel: threading.Event) -> None:
        started.set()
        assert cancel.wait(2)
        cancelled.set()

    executor = PolicySkillExecutor(SyntheticController(), {}, navigation_handler=handler)
    now = [0.0]
    runner = PolicyRunner(build_policy({"id": "limit", "type": "timeout", "params": {"seconds": .1},
                                      "children": [skill(locate())]}), executor=executor, clock=lambda: now[0])
    try:
        runner.tick()
        assert started.wait(1)
        now[0] = .2
        runner.tick()
        assert cancelled.wait(1)
        assert runner.root.status is Status.FAILURE
    finally:
        runner.halt()
        assert executor.close()
        assert not executor._worker.is_alive()


@pytest.mark.parametrize("fail_move", [False, True])
def test_runner_locate_then_move_sequence(fail_move: bool) -> None:
    calls: list[str] = []

    def handler(config: dict[str, Any], cancel: threading.Event) -> None:
        assert not cancel.is_set()
        calls.append(config["type"])
        if fail_move and config["type"] == "nav_move_to":
            raise ValueError("route blocked")

    executor = PolicySkillExecutor(SyntheticController(), {}, navigation_handler=handler)
    runner = PolicyRunner(build_policy({"id": "sequence", "type": "sequence", "children": [
        skill(locate(), "locate"), skill(move(), "move")]}), executor=executor)
    try:
        deadline = time.monotonic() + 2
        while time.monotonic() < deadline:
            runner.tick()
            if runner.root.status in (Status.SUCCESS, Status.FAILURE):
                break
            time.sleep(.005)
        assert runner.root.status is (Status.FAILURE if fail_move else Status.SUCCESS)
        assert calls == ["nav_locate", "nav_move_to"]
        if fail_move:
            assert "route blocked" in executor.last_error
    finally:
        runner.halt()
        assert executor.close()


def test_selector_preemption_cancels_navigation() -> None:
    started, cancelled = threading.Event(), threading.Event()
    selected = [False]

    class PriorityCondition(Node):
        def _tick(self, world: Any) -> Status:
            return Status.SUCCESS if selected[0] else Status.FAILURE

    def handler(config: dict[str, Any], cancel: threading.Event) -> None:
        started.set()
        assert cancel.wait(2)
        cancelled.set()

    executor = PolicySkillExecutor(SyntheticController(), {}, navigation_handler=handler)
    nav = build_policy(skill(move()))
    runner = PolicyRunner(ReactiveSelector("selector", [PriorityCondition("priority"), nav]), executor=executor)
    try:
        runner.tick()
        assert started.wait(1)
        selected[0] = True
        runner.tick()
        assert runner.root.status is Status.SUCCESS
        assert cancelled.wait(1)
        assert nav.status is None
    finally:
        runner.halt()
        assert executor.close()
