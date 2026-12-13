"""Policy runtime navigation injection binds one generation and cancels before join."""
from __future__ import annotations

import threading
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest

from gamepilot.devices.synthetic_test import SyntheticController
from gamepilot.policy.store import save_policy
from gamepilot.project import Project
from gamepilot.session import DeviceSession


@pytest.fixture()
def session(tmp_path: Path) -> Iterator[DeviceSession]:
    controller = SyntheticController()
    controller.connect()
    created = DeviceSession("synthetic:nav-policy", controller,
                            Project(root=str(tmp_path / "wf")).ensure(), lambda *args: None)
    try:
        yield created
    finally:
        created.stop()


def test_runtime_injects_exact_generation_and_revokes_on_signal_and_restart(
    session: DeviceSession, monkeypatch: pytest.MonkeyPatch,
) -> None:
    captured: list[Any] = []
    started, cancelled = threading.Event(), threading.Event()

    class Tasks:
        def __init__(self, bound: Any, *, generation: object, is_current: Any) -> None:
            assert bound is session
            self.generation, self.is_current = generation, is_current
            captured.append(self)

        def execute(self, config: dict[str, Any], cancel: threading.Event) -> None:
            assert self.is_current()
            started.set()
            assert cancel.wait(2)
            assert not self.is_current()
            cancelled.set()

    monkeypatch.setattr("gamepilot.nav.policy_tasks.PolicyNavigationTasks", Tasks)
    action = {"type": "nav_locate", "map_id": "a" * 32,
              "tracking": {"roi": [0, 0, 1, 1]}, "timeout_ms": 1000}
    save_policy(session.project.root, {"version": 1, "root": {
        "id": "nav", "type": "skill", "params": {"action": action}}})
    first = session.policy.start()
    executor = session.policy._executor
    assert captured[0].is_current()
    assert executor is not None
    executor.run_node(action, {}, "nav")
    assert started.wait(1)
    session.policy.request_stop(run_id="stale-run")
    assert captured[0].is_current()
    session.policy.request_stop(run_id=first["runId"])
    assert cancelled.wait(1)
    assert not captured[0].is_current()
    session.policy.stop(run_id=first["runId"])
    assert executor._worker is not None and not executor._worker.is_alive()
    assert not session.policy.active
    second = session.policy.start()
    assert second["runId"] != first["runId"]
    assert captured[1].is_current()
    assert not captured[0].is_current()
    assert captured[0].generation is not captured[1].generation
    session.policy.stop()
    assert not captured[1].is_current()


def test_stop_signal_cannot_retarget_new_executor_during_restart(session: DeviceSession) -> None:
    from gamepilot.core.policy.policy_execution import PolicySkillExecutor
    from gamepilot.sessions.policy_runtime import _RunSignal

    entered, resume = threading.Event(), threading.Event()

    class PausedCancel(threading.Event):
        def set(self) -> None:
            entered.set()
            assert resume.wait(2)
            super().set()

    runtime = session.policy
    old_cancel, new_cancel = PausedCancel(), threading.Event()
    old_executor = PolicySkillExecutor(session.controller, {})
    new_executor = PolicySkillExecutor(session.controller, {})
    root = session._root_key(session.project.root)
    runtime._run_signal = _RunSignal("old", root, old_cancel, old_executor, object())
    thread = threading.Thread(target=lambda: runtime.request_stop(root, "old"))
    try:
        thread.start()
        assert entered.wait(1)
        runtime._run_signal = _RunSignal("new", root, new_cancel, new_executor, object())
        runtime._executor = new_executor
        runtime._cancel = new_cancel
        runtime._run_id = "new"
        resume.set()
        thread.join(2)
        assert not thread.is_alive()
        assert old_cancel.is_set() and old_executor._stop_requested
        assert not new_cancel.is_set() and not new_executor._stop_requested
    finally:
        resume.set()
        thread.join(2)
        runtime._run_signal = None
        old_executor.close()
        new_executor.close()


def test_failed_persistent_touch_cleanup_blocks_runtime_restart(session: DeviceSession, monkeypatch: pytest.MonkeyPatch) -> None:
    from gamepilot.core.policy.policy_engine import Status

    def touch(phase: str, x: float, y: float) -> None:
        if phase == "up":
            raise RuntimeError("UP unconfirmed")

    monkeypatch.setattr(session.controller, "touch", touch)
    action = {"type": "touch", "phase": "down", "x": .4, "y": .6}
    save_policy(session.project.root, {"version": 1, "root": {
        "id": "down", "type": "skill", "params": {"action": action}}})
    session.policy.start()
    executor = session.policy._executor
    assert executor is not None
    executor.run_node(action, {}, "down")
    with executor._cond:
        assert executor._cond.wait_for(lambda: executor._job.done, 1)
    assert executor.run_node(action, {}, "down") is Status.SUCCESS
    stopped = session.policy.stop()
    assert stopped["status"] == "error"
    assert session.policy.active
    with pytest.raises(RuntimeError, match="上一次停止未确认"):
        session.policy.start()
