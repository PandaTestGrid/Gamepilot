"""引擎后台动作队列：执行、循环、取消、设备输入锁。"""

from __future__ import annotations

import time

import pytest

from gamepilot.core.agent_queue import AgentTaskQueue


class FakeSession:
    def __init__(self) -> None:
        self.calls: list[tuple[object, ...]] = []

    def tap(self, x: float, y: float) -> None:
        self.calls.append(("tap", round(x, 3), round(y, 3)))

    def swipe(self, x1: float, y1: float, x2: float, y2: float, duration: float) -> None:
        self.calls.append(("swipe", round(x2, 3), round(y2, 3), round(duration, 3)))

    def press(self, name: str) -> None:
        self.calls.append(("key", name))

    def touch(self, phase: str, x: float, y: float) -> None:
        self.calls.append(("touch", phase, round(x, 3), round(y, 3)))


def _wait_status(queue: AgentTaskQueue, task_id: str, status: str, timeout: float = 3.0) -> dict:
    deadline = time.time() + timeout
    while time.time() < deadline:
        task = queue.get(task_id)
        if task and task["status"] == status:
            return task
        time.sleep(0.01)
    raise AssertionError(f"任务没有进入 {status}: {queue.get(task_id)}")


def test_run_actions_repeat_and_lock() -> None:
    events: list[dict] = []
    queue = AgentTaskQueue(events.append)
    session = FakeSession()

    task = queue.submit(
        device_id="dev-1",
        session=session,
        actions=[{"type": "tap", "x": 0.4, "y": 0.6}, {"type": "key", "key": "back"}],
        repeat=2,
        interval_ms=0,
    )
    done = _wait_status(queue, task["taskId"], "done")
    assert done["step"] == 4
    assert session.calls == [
        ("tap", 0.4, 0.6),
        ("key", "back"),
        ("tap", 0.4, 0.6),
        ("key", "back"),
    ]
    assert any(event["kind"] == "started" for event in events)
    assert any(event["kind"] == "done" for event in events)


def test_device_lock_and_cancel_then_resubmit() -> None:
    queue = AgentTaskQueue(lambda payload: None)
    session = FakeSession()
    first = queue.submit(
        device_id="dev-1",
        session=session,
        actions=[{"type": "wait", "ms": 500}],
        repeat=5,
    )
    with pytest.raises(ValueError, match="后台任务"):
        queue.submit(device_id="dev-1", session=session, actions=[{"type": "tap", "x": 0.1, "y": 0.1}])
    queue.cancel(first["taskId"])
    _wait_status(queue, first["taskId"], "cancelled")
    second = queue.submit(device_id="dev-1", session=session, actions=[{"type": "tap", "x": 0.2, "y": 0.3}])
    _wait_status(queue, second["taskId"], "done")


def test_joystick_sends_down_move_up() -> None:
    queue = AgentTaskQueue(lambda payload: None)
    session = FakeSession()
    task = queue.submit(
        device_id="dev-1",
        session=session,
        actions=[{"type": "joystick", "direction": "up_right", "durationMs": 50}],
    )
    _wait_status(queue, task["taskId"], "done")
    phases = [call for call in session.calls if call[0] == "touch"]
    assert [call[1] for call in phases] == ["down", "move", "up"]
    assert phases[1][2] > 0.18
    assert phases[1][3] < 0.8


def test_cancel_all_active_only_cancels_running_tasks() -> None:
    queue = AgentTaskQueue(lambda payload: None)
    session = FakeSession()
    task = queue.submit(
        device_id="dev-1",
        session=session,
        actions=[{"type": "wait", "ms": 500}],
        repeat=5,
    )

    assert queue.cancel_all_active() == 1
    _wait_status(queue, task["taskId"], "cancelled")
    assert queue.cancel_all_active() == 0
