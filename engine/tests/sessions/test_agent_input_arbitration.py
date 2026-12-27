"""AI respects the connected input route; a real manual intent always wins."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest

from gamepilot.core.graph import Graph
from gamepilot.devices.synthetic_test import SyntheticController
from gamepilot.project import Project
from gamepilot.sessions.agent_input import AgentInputArbiter, AgentInputTakenOverError
from gamepilot.sessions.device import DeviceSession

from .test_realtime_input import RealtimeController, key, touch

AGENT = "agent:00000000-0000-4000-8000-000000000001"
MANUAL = "manual:00000000-0000-4000-8000-000000000002"


def _session(tmp_path: Path, controller: SyntheticController) -> DeviceSession:
    controller.connect()
    graph = Graph.from_dict(
        {"flow": {"steps": [{"id": "start", "type": "manual"}]}}, str(tmp_path)
    )
    graph.save(str(tmp_path / "graph.json"))
    return DeviceSession(
        "test:agent-input", controller, Project(root=str(tmp_path)).ensure(), lambda *_: None
    )


def test_arbiter_revokes_inflight_agent_before_manual_waits(tmp_path: Path) -> None:
    arbiter = AgentInputArbiter()
    cancel = arbiter.acquire(AGENT)
    assert not cancel.is_set()

    assert arbiter.begin_manual() == (AGENT,)
    assert cancel.is_set()
    with pytest.raises(AgentInputTakenOverError, match="用户已接管"):
        arbiter.acquire(AGENT)
    arbiter.end_manual()


def test_agent_release_lifts_unpaired_touch_before_reusing_owner(tmp_path: Path) -> None:
    events = []

    class Controller(SyntheticController):
        def touch(self, phase: str, x: float, y: float) -> None:
            events.append((phase, x, y))

    session = _session(tmp_path, Controller())
    try:
        for x in (0.2, 0.4):
            session.acquire_agent_input(AGENT)
            session.touch("down", x, 0.3, AGENT)
            session.release_agent_input(AGENT)
        assert events == [
            ("down", 0.2, 0.3), ("up", 0.2, 0.3),
            ("down", 0.4, 0.3), ("up", 0.4, 0.3),
        ]
    finally:
        session.stop()


def test_manual_takeover_releases_agent_button_then_continues_with_manual_input(
    tmp_path: Path,
) -> None:
    class Controller(SyntheticController):
        def __init__(self) -> None:
            super().__init__()
            self.order: list[tuple[float, str]] = []

        def touch(self, phase: str, x: float, _y: float) -> None:
            self.order.append((x, phase))

    controller = Controller()
    notifications: list[tuple[str, dict[str, Any]]] = []
    session = _session(tmp_path, controller)
    session.emit = lambda method, payload: notifications.append((method, payload))
    try:
        session.acquire_agent_input(AGENT)
        session.touch("down", 0.2, 0.3, AGENT)
        session.touch("down", 0.6, 0.7, MANUAL)
        session.touch("up", 0.6, 0.7, MANUAL)

        assert controller.order == [
            (0.2, "down"),
            (0.2, "up"),
            (0.6, "down"),
            (0.6, "up"),
        ]
        takeover = next(item for item in notifications if item[0] == "safety.interrupt")
        assert takeover[1]["reason"] == "manual_input"
        assert takeover[1]["deviceId"] == session.device_id
        with pytest.raises(AgentInputTakenOverError, match="用户已接管"):
            session.touch("move", 0.3, 0.4, AGENT)
    finally:
        session.stop()


def test_manual_realtime_input_releases_agent_multitouch_and_key(tmp_path: Path) -> None:
    controller = RealtimeController()
    notifications: list[tuple[str, dict[str, Any]]] = []
    session = _session(tmp_path, controller)
    session.emit = lambda method, payload: notifications.append((method, payload))
    try:
        session.acquire_agent_input(AGENT)
        session.realtime_input(AGENT, touch("down"))
        session.realtime_input(AGENT, key("down"))
        session.realtime_input(MANUAL, touch("down"))

        assert controller.active_touches[1] == (MANUAL, 0.2, 0.3)
        assert not any(owner == AGENT for owner, _x, _y in controller.active_touches.values())
        assert any(event == ("key", "up", 29, 0, 0) for event in controller.calls)
        assert any(method == "safety.interrupt" for method, _payload in notifications)
        with pytest.raises(AgentInputTakenOverError, match="用户已接管"):
            session.realtime_input(AGENT, touch("move"))
        session.realtime_input(MANUAL, touch("up"))
    finally:
        session.stop()
