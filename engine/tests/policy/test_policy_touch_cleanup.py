"""Persistent policy touch ownership and cleanup, using a recording-only controller."""
from __future__ import annotations

import threading
import time
from typing import Any

import pytest

from gamepilot.core.policy.policy_engine import PolicyRunner, Status
from gamepilot.core.policy.policy_execution import PolicySkillExecutor
from gamepilot.core.policy.policy_model import build_policy


class Controller:
    def __init__(self, *, fail_up: bool = False, fail_down: bool = False) -> None:
        self.events: list[tuple[str, float, float]] = []
        self.fail_up, self.fail_down = fail_up, fail_down

    def touch(self, phase: str, x: float, y: float) -> None:
        self.events.append((phase, x, y))
        if (phase == "up" and self.fail_up) or (phase == "down" and self.fail_down):
            raise RuntimeError("transport failed")


def action(phase: str) -> dict[str, Any]:
    return {"type": "touch", "phase": phase, "x": .4, "y": .6}


def finish(executor: PolicySkillExecutor, raw: dict[str, Any], node: str) -> Status:
    deadline = time.monotonic() + 2
    while time.monotonic() < deadline:
        result = executor.run_node(raw, {}, node)
        if result is not Status.RUNNING:
            return result
        time.sleep(.002)
    pytest.fail("worker did not complete")


@pytest.mark.parametrize("consume", [True, False])
def test_close_releases_completed_down(consume: bool) -> None:
    controller = Controller()
    executor = PolicySkillExecutor(controller, {})
    if consume:
        assert finish(executor, action("down"), "down") is Status.SUCCESS
    else:
        executor.run_node(action("down"), {}, "down")
        with executor._cond:
            assert executor._cond.wait_for(lambda: executor._job.done, 1)
    assert executor.close()
    assert [e[0] for e in controller.events] == ["down", "up"]


def test_explicit_up_has_no_duplicate_cleanup_and_reentry_no_extra_down() -> None:
    controller = Controller()
    executor = PolicySkillExecutor(controller, {})
    try:
        assert finish(executor, action("down"), "down") is Status.SUCCESS
        assert finish(executor, action("move"), "move") is Status.SUCCESS
        assert finish(executor, action("up"), "up") is Status.SUCCESS
    finally:
        assert executor.close()
    assert [e[0] for e in controller.events] == ["down", "move", "up"]
    controller = Controller()
    executor = PolicySkillExecutor(controller, {})
    assert finish(executor, action("down"), "down") is Status.SUCCESS
    assert finish(executor, action("down"), "down") is Status.FAILURE
    assert executor.close()
    assert [e[0] for e in controller.events] == ["down", "up"]


@pytest.mark.parametrize("explicit_up", [False, True])
def test_failed_up_poison_gate_even_when_worker_done(explicit_up: bool) -> None:
    controller = Controller(fail_up=True)
    executor = PolicySkillExecutor(controller, {})
    assert finish(executor, action("down"), "down") is Status.SUCCESS
    if explicit_up:
        assert finish(executor, action("up"), "up") is Status.FAILURE
    assert not executor.close()
    assert executor.run_node(action("down"), {}, "next") is Status.FAILURE
    assert sum(e[0] == "down" for e in controller.events) == 1


def test_failed_down_is_released_conservatively() -> None:
    controller = Controller(fail_down=True)
    executor = PolicySkillExecutor(controller, {})
    assert finish(executor, action("down"), "down") is Status.FAILURE
    assert executor.close()
    assert [e[0] for e in controller.events] == ["down", "up"]


@pytest.mark.parametrize("halt", [False, True])
def test_sequence_preserves_touch_across_delay_and_halt_releases(halt: bool) -> None:
    controller = Controller()
    executor = PolicySkillExecutor(controller, {})
    def leaf(node: str, raw: dict[str, Any]) -> dict[str, Any]:
        return {"id": node, "type": "skill", "params": {"action": raw}}
    runner = PolicyRunner(build_policy({"id": "seq", "type": "sequence", "children": [
        leaf("down", action("down")), leaf("wait", {"type": "delay", "duration_ms": 100}),
        leaf("move", action("move")), leaf("up", action("up"))]}), executor=executor)
    try:
        deadline = time.monotonic() + 2
        while time.monotonic() < deadline:
            runner.tick()
            if halt and runner.root.children[1].status is Status.RUNNING:
                assert [e[0] for e in controller.events] == ["down"]
                runner.halt()
                break
            if runner.root.status is Status.SUCCESS:
                break
            time.sleep(.002)
    finally:
        runner.halt()
        assert executor.close()
    assert [e[0] for e in controller.events] == (["down", "up"] if halt else ["down", "move", "up"])


def test_timeout_releases_down_from_earlier_successful_leaf() -> None:
    controller = Controller()
    executor = PolicySkillExecutor(controller, {})
    now = [0.0]
    tree = {"id": "timeout", "type": "timeout", "params": {"seconds": .1}, "children": [
        {"id": "seq", "type": "sequence", "children": [
            {"id": "down", "type": "skill", "params": {"action": action("down")}},
            {"id": "delay", "type": "skill", "params": {"action": {"type": "delay", "duration_ms": 10000}}},
        ]}]}
    runner = PolicyRunner(build_policy(tree), executor=executor, clock=lambda: now[0])
    try:
        runner.tick()
        with executor._cond:
            assert executor._cond.wait_for(lambda: executor._job.done, 1)
        runner.tick()
        assert [e[0] for e in controller.events] == ["down"]
        now[0] = .2
        runner.tick()
        assert runner.root.status is Status.FAILURE
    finally:
        runner.halt()
        assert executor.close()
    assert [e[0] for e in controller.events] == ["down", "up"]


def test_navigation_waits_for_persistent_touch_release() -> None:
    controller = Controller()
    seen = threading.Event()
    def navigation(config: dict[str, Any], cancel: threading.Event) -> None:
        assert [e[0] for e in controller.events] == ["down", "up"]
        seen.set()
    executor = PolicySkillExecutor(controller, {}, navigation_handler=navigation)
    assert finish(executor, action("down"), "down") is Status.SUCCESS
    nav = {"type": "nav_locate", "map_id": "a" * 32, "tracking": {"roi": [0, 0, 1, 1]}, "timeout_ms": 1000}
    assert finish(executor, nav, "nav") is Status.SUCCESS
    assert seen.is_set()
    assert executor.close()
