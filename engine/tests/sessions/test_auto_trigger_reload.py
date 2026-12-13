"""Schedule registration survives graph persistence; no device or worker is started."""

from datetime import datetime
from pathlib import Path
from typing import Any

import pytest

from gamepilot.devices.synthetic_test import SyntheticController
from gamepilot.project import Project
from gamepilot.session import DeviceSession


@pytest.fixture()
def clock(monkeypatch: pytest.MonkeyPatch) -> list[datetime]:
    now = [datetime(2026, 11, 20, 8, 59)]

    class Clock(datetime):
        @classmethod
        def now(cls, tz: Any = None) -> datetime:
            return now[0]

    monkeypatch.setattr("gamepilot.sessions.execution.datetime", Clock)
    monkeypatch.setattr("gamepilot.sessions.execution.time.time", lambda: now[0].timestamp())
    return now


def _session(tmp_path: Path) -> DeviceSession:
    session = DeviceSession(
        "synthetic:registration", SyntheticController(), Project(root=str(tmp_path)).ensure(), lambda *_: None
    )
    graph = session.graph.to_dict()
    graph["defaults"] = {"evidence": False}
    graph["flow"] = {"steps": [
        {"id": "trigger", "type": "schedule", "params": {"mode": "daily", "at": "09:00", "auto": True}},
        {"id": "wait", "type": "delay", "params": {"ms": 600_000}},
    ]}
    session.save_graph(graph)
    return session


def test_save_after_deadline_preserves_due_daily_run(tmp_path: Path, clock: list[datetime]) -> None:
    session = _session(tmp_path)
    due = datetime(2026, 11, 20, 9).timestamp()
    assert session._auto_at == due
    clock[0] = datetime(2026, 11, 20, 9, 0, 1)
    graph = session.graph.to_dict()
    graph["flow"]["steps"][1]["params"]["ms"] = 1000
    graph["flow"]["steps"][0]["name"] = "Daily renamed"
    session.save_graph(graph)
    assert session._auto_at == due, "saving a non-trigger edit must not skip today's pending run"
    session._maybe_auto_run()
    assert session.running
    assert session._auto_at == datetime(2026, 11, 21, 9).timestamp()
    session.stop_run()


def test_reload_does_not_revive_explicitly_stopped_schedule(tmp_path: Path, clock: list[datetime]) -> None:
    session = _session(tmp_path)
    session.stop_run()
    session.reload_graph()
    assert session._auto_at is None
    clock[0] = datetime(2026, 11, 20, 9, 0, 1)
    session._maybe_auto_run()
    assert not session.running


def test_interval_reload_does_not_extend_countdown(tmp_path: Path, clock: list[datetime]) -> None:
    session = _session(tmp_path)
    graph = session.graph.to_dict()
    graph["flow"]["steps"][0] = {"id": "trigger", "type": "interval", "params": {"every": 1, "unit": "minutes"}}
    session.save_graph(graph)
    due = session._auto_at
    clock[0] = datetime(2026, 11, 20, 8, 59, 30)
    session.reload_graph()
    assert session._auto_at == due
    # Same trigger in a different workflow is a different registration.
    session.project = Project(root=str(tmp_path / "other")).ensure()
    session.save_graph(graph)
    assert session._auto_at == datetime(2026, 11, 20, 9, 0, 30).timestamp()


def test_changing_trigger_rearms_and_disabling_cancels(tmp_path: Path, clock: list[datetime]) -> None:
    session = _session(tmp_path)
    graph = session.graph.to_dict()
    graph["flow"]["steps"][0]["params"]["at"] = "10:00"
    session.save_graph(graph)
    assert session._auto_at == datetime(2026, 11, 20, 10).timestamp()
    graph["flow"]["steps"][0]["params"]["auto"] = False
    session.save_graph(graph)
    assert session._auto_at is None
    graph["flow"]["steps"][0]["params"]["auto"] = True
    session.save_graph(graph)
    assert session._auto_at == datetime(2026, 11, 20, 10).timestamp()
