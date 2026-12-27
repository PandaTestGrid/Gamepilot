"""全局急停：停掉所有会话的活动任务并释放输入。"""

from __future__ import annotations

import threading
from types import SimpleNamespace

from gamepilot.core.emergency_stop import interrupt_foreground_sessions, stop_all_activities


class FakeRunner:
    def __init__(self, root: str, busy: bool = True) -> None:
        self.root = root
        self.busy = busy


class FakeRuntime:
    def __init__(self, active: bool) -> None:
        self.active = active
        self.reasons: list[str] = []

    def stop(self, *, reason: str) -> None:
        self.reasons.append(reason)
        self.active = False


class FakeSession:
    def __init__(self, device_id: str, roots: dict[str, bool]) -> None:
        self.device_id = device_id
        self.lock = threading.Lock()
        self.runners = {root: FakeRunner(root, busy) for root, busy in roots.items()}
        self.policy = FakeRuntime(active=True)
        self.jev = FakeRuntime(active=False)
        self.stopped: list[str] = []
        self.released = 0

    def _runner_busy(self, runner: FakeRunner) -> bool:
        return runner.busy

    def _root_busy(self, root: str) -> bool:
        return self.runners[root].busy

    def stop_run(self, root: str) -> None:
        self.stopped.append(root)
        self.runners[root].busy = False
        # 停父工作流会一并停掉子工作流。
        if root == "/p/甲/自动化":
            for name, runner in self.runners.items():
                if name.startswith(root + "/"):
                    runner.busy = False

    def release_realtime(self) -> None:
        self.released += 1


def test_emergency_stop_stops_all_activity_without_double_stopping_subflows() -> None:
    session = FakeSession(
        "dev-1",
        {
            "/p/甲/自动化/sub": True,
            "/p/甲/自动化": True,
            "/p/乙/斗技": False,
        },
    )

    summary = stop_all_activities(
        [session],
        cancel_background_tasks=lambda: 2,
        cancel_ai_chats=lambda: 1,
    )

    assert session.policy.reasons == ["Esc×2 急停"]
    assert session.stopped == ["/p/甲/自动化"]
    assert session.released == 1
    assert summary == {
        "workflows": [{"deviceId": "dev-1", "root": "/p/甲/自动化"}],
        "policy": ["dev-1"],
        "jev": [],
        "backgroundTasks": 2,
        "aiChats": 1,
    }


def test_one_session_failure_does_not_block_others() -> None:
    class Broken(FakeSession):
        def stop_run(self, root: str) -> None:
            raise RuntimeError("boom")

    broken = Broken("dev-1", {"/p/a": True})
    healthy = FakeSession("dev-2", {"/p/b": True})

    summary = stop_all_activities([broken, healthy])

    assert healthy.stopped == ["/p/b"]
    assert healthy.released == 1
    assert {"deviceId": "dev-2", "root": "/p/b"} in summary["workflows"]


def test_user_takeover_only_interrupts_foreground_pc_automation() -> None:
    foreground = FakeSession("dev-1", {"/p/前台": True})
    foreground.controller = SimpleNamespace(post="global")
    background = FakeSession("dev-2", {"/p/后台": True})
    background.controller = SimpleNamespace(post="message", post_to_pid=True)
    idle = FakeSession("dev-3", {})
    idle.policy.active = False
    idle.controller = SimpleNamespace(post="global")
    calls: list[str] = []

    def cancel_device(device_id: str) -> int:
        calls.append(device_id)
        return 2 if device_id == "dev-1" else 0

    summary = interrupt_foreground_sessions(
        [foreground, background, idle], cancel_device_tasks=cancel_device
    )

    assert foreground.stopped == ["/p/前台"]
    assert background.stopped == []
    assert idle.stopped == []
    assert calls == ["dev-1", "dev-3"]
    assert summary["workflows"] == [{"deviceId": "dev-1", "root": "/p/前台"}]
    assert summary["backgroundTasks"] == 2
    assert summary["policy"] == ["dev-1"]
