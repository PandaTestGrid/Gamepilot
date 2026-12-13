"""A scheduled workflow keeps its deadline after the user opens another workflow/page."""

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


def _daily_steps() -> list[dict[str, Any]]:
    return [
        {"id": "trigger", "type": "schedule", "params": {"mode": "daily", "at": "09:00", "auto": True}},
        {"id": "wait", "type": "delay", "params": {"ms": 600_000}},
    ]


def _session(tmp_path: Path) -> DeviceSession:
    session = DeviceSession(
        "synthetic:background", SyntheticController(), Project(root=str(tmp_path / "daily")).ensure(), lambda *_: None
    )
    graph = session.graph.to_dict()
    graph["defaults"] = {"evidence": False}
    graph["flow"] = {"steps": _daily_steps()}
    session.save_graph(graph)
    return session


def _switch_to_manual_workflow(session: DeviceSession, tmp_path: Path) -> str:
    """用户点开另一份（手动触发器）工作流：画布换页，定时那份退到后台。"""
    session.project = Project(root=str(tmp_path / "other")).ensure()
    graph = session.graph.to_dict()
    graph["defaults"] = {"evidence": False}
    graph["flow"] = {"steps": [
        {"id": "trigger", "type": "manual", "params": {}},
        {"id": "wait", "type": "delay", "params": {"ms": 1000}},
    ]}
    session.save_graph(graph)
    return session._root_key(str(tmp_path / "other"))


def test_switching_to_another_workflow_keeps_the_daily_deadline(tmp_path: Path, clock: list[datetime]) -> None:
    session = _session(tmp_path)
    daily = session._root_key(str(tmp_path / "daily"))
    assert session._auto_schedules[daily] == datetime(2026, 11, 20, 9).timestamp()

    _switch_to_manual_workflow(session, tmp_path)
    assert session._auto_at is None, "看的是手动工作流，它自己不该排期"
    assert session._auto_schedules[daily] == datetime(2026, 11, 20, 9).timestamp(), "切页不能丢掉已排好的定时"

    clock[0] = datetime(2026, 11, 20, 9, 0, 1)
    session._maybe_auto_run()
    assert session.running, "到点必须自动开始（哪怕画布看的是另一份工作流）"
    assert session._root_busy(daily)
    assert session._auto_schedules[daily] == datetime(2026, 11, 21, 9).timestamp(), "跑完排下一次"
    session.stop()


def test_background_schedule_runs_while_another_workflow_is_viewed(tmp_path: Path, clock: list[datetime]) -> None:
    session = _session(tmp_path)
    daily = session._root_key(str(tmp_path / "daily"))
    viewed = _switch_to_manual_workflow(session, tmp_path)
    # 用户在看手动工作流：它的运行不能取消后台定时，也不能被后台定时顶掉。
    assert session._auto_schedules.get(viewed) is None
    clock[0] = datetime(2026, 11, 20, 9, 0, 1)
    session._maybe_auto_run()
    assert session._root_busy(daily)
    assert not session._root_busy(viewed)
    session.stop()


def test_stopping_a_run_keeps_the_next_daily_schedule(tmp_path: Path, clock: list[datetime]) -> None:
    """手动跑一下再停，不能把之后每天的定时一起丢掉。"""
    session = _session(tmp_path)
    daily = session._root_key(str(tmp_path / "daily"))
    clock[0] = datetime(2026, 11, 20, 9, 0, 1)
    session._maybe_auto_run()
    assert session._root_busy(daily)
    session.stop_run()
    assert not session._root_busy(daily)
    assert session._auto_schedules[daily] == datetime(2026, 11, 21, 9).timestamp(), "停掉这次，明天照跑"
    session._maybe_auto_run()
    assert not session.running, "刚停掉的不会被立刻重新拉起"
    clock[0] = datetime(2026, 11, 21, 9, 0, 1)
    session._maybe_auto_run()
    assert session._root_busy(daily)
    session.stop()


def test_stopping_an_interval_workflow_cancels_its_next_trigger(tmp_path: Path, clock: list[datetime]) -> None:
    session = _session(tmp_path)
    graph = session.graph.to_dict()
    graph["flow"] = {"steps": [
        {"id": "trigger", "type": "interval", "params": {"every": 5, "unit": "minutes", "auto": True}},
        {"id": "wait", "type": "delay", "params": {"ms": 600_000}},
    ]}
    session.save_graph(graph)
    key = session._root_key(str(tmp_path / "daily"))
    assert key in session._auto_schedules
    session.stop_run()
    assert session._auto_schedules.get(key) is None, "间隔循环的停止就是关闸"
    session.stop()
