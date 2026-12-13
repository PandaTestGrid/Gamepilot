"""Real FollowRun/planner/private input on saved masks and a synthetic transport."""
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from types import SimpleNamespace
from typing import Any

import numpy as np
import pytest

from gamepilot.core.policy.policy_engine import PolicyRunner, Status
from gamepilot.core.policy.policy_execution import PolicySkillExecutor
from gamepilot.core.policy.policy_model import build_policy
from gamepilot.nav import follow_runtime, policy_tasks, store, walkability
from gamepilot.nav.input_reservation import is_reserved

from .test_realtime_input import session as session


def prepare(session: Any, tmp_path: Any, monkeypatch: pytest.MonkeyPatch) -> dict[str, Any]:
    monkeypatch.setenv("GAMEPILOT_CONFIG_DIR", str(tmp_path / "nav"))
    image = np.full((100, 100, 3), 220, np.uint8)
    navmap = store.create_from_image("test", image)
    store.save_patch(navmap.id, {"waypoints": [{"id": "wp-a", "name": "goal", "x": 40, "y": 50}]})
    walkability.update(navmap.id, 0, [{"kind": "rect", "x": 0, "y": 0, "width": 100, "height": 100, "state": 2}], save=True)
    session._latest_frame = SimpleNamespace(index=1, ts=time.time(), image=image)
    session.running = True  # A policy owns session.running; its delegate must still work.
    return {"type": "nav_move_to", "map_id": navmap.id, "waypoint_id": "wp-a",
            "tracking": {"roi": [0, 0, 1, 1]}, "joystick": {"center": [.2, .8], "radius": .05},
            "follow": {"steeringMode": "north-up", "tolerance": 12, "lookahead": 30},
            "calibrated": True, "timeout_ms": 2000}


@pytest.mark.parametrize("outcome", ["arrived", "cancel", "timeout", "mask_change", "lost"])
def test_real_follow_lifecycle(session: Any, tmp_path: Any, monkeypatch: pytest.MonkeyPatch, outcome: str) -> None:
    raw = prepare(session, tmp_path, monkeypatch)
    if outcome == "timeout":
        raw["timeout_ms"] = 200
    pose = [10.]
    def track(*_: Any) -> Any:
        if pose[0] < 0:
            return None
        return SimpleNamespace(x=pose[0], y=50., score=.9)
    monkeypatch.setattr(policy_tasks.tracking, "track", track)
    # FollowRun's default tracker is bound at definition time; inject only perception.
    original = follow_runtime.FollowRun
    monkeypatch.setattr(policy_tasks, "FollowRun", lambda *args, **kwargs: original(*args, tracker=track, **kwargs))
    cancel = threading.Event()
    tasks = policy_tasks.PolicyNavigationTasks(session, generation=object(), is_current=lambda: True)
    with ThreadPoolExecutor(max_workers=1) as pool:
        result = pool.submit(tasks.execute, raw, cancel)
        deadline = time.monotonic() + 3
        changed = False
        mask_changed = False
        while not result.done() and time.monotonic() < deadline:
            old = session._latest_frame
            session._latest_frame = SimpleNamespace(index=old.index + 1, ts=time.time(), image=old.image)
            if session.controller.pointer_events:
                changed = True
                if outcome == "arrived":
                    pose[0] = min(40., pose[0] + 2.)
                elif outcome == "cancel":
                    cancel.set()
                elif outcome == "lost":
                    pose[0] = -1
                elif outcome == "mask_change" and not mask_changed:
                    walkability.update(raw["map_id"], 1, [], save=True)
                    mask_changed = True
            time.sleep(.025)
        if not changed:
            result.result(timeout=3)
            pytest.fail("FollowRun never sent a tracked input")
        if outcome == "arrived":
            result.result(timeout=3)
        else:
            with pytest.raises((RuntimeError, TimeoutError)):
                result.result(timeout=3)
    assert not session._realtime_touches
    assert not session._manual_touch
    owners = {event[2] for event in session.controller.pointer_events}
    assert len(owners) == 1
    assert not is_reserved(session.device_id, next(iter(owners)))
    assert session.controller.pointer_events[-1][0] == "up"


def test_runner_locate_move_real_follow_sequence(session: Any, tmp_path: Any, monkeypatch: pytest.MonkeyPatch) -> None:
    move = prepare(session, tmp_path, monkeypatch)
    locate = {key: move[key] for key in ("map_id", "tracking", "timeout_ms")}
    locate["type"] = "nav_locate"
    pose = [10.]
    def track(*_: Any) -> Any:
        return SimpleNamespace(x=pose[0], y=50., score=.9)
    monkeypatch.setattr(policy_tasks.tracking, "track", track)
    original = follow_runtime.FollowRun
    monkeypatch.setattr(policy_tasks, "FollowRun", lambda *args, **kwargs: original(*args, tracker=track, **kwargs))
    tasks = policy_tasks.PolicyNavigationTasks(session, generation=object(), is_current=lambda: True)
    calls = []
    def execute(raw: dict[str, Any], cancel: threading.Event) -> None:
        calls.append(raw["type"])
        tasks.execute(raw, cancel)
    executor = PolicySkillExecutor(session.controller, {}, input_guard=session._automatic_input,
                                   navigation_handler=execute)
    tree = build_policy({"id": "sequence", "type": "sequence", "children": [
        {"id": "locate", "type": "skill", "params": {"action": locate}},
        {"id": "move", "type": "skill", "params": {"action": move}}]})
    runner = PolicyRunner(tree, executor=executor)
    try:
        deadline = time.monotonic() + 3
        while time.monotonic() < deadline:
            old = session._latest_frame
            session._latest_frame = SimpleNamespace(index=old.index + 1, ts=time.time(), image=old.image)
            runner.tick()
            if session.controller.pointer_events:
                pose[0] = min(40., pose[0] + 2.)
            if runner.root.status in (Status.SUCCESS, Status.FAILURE):
                break
            time.sleep(.025)
        assert runner.root.status is Status.SUCCESS, executor.last_error
        assert calls == ["nav_locate", "nav_move_to"]
        assert session.controller.pointer_events
        assert not session._realtime_touches and not session._manual_touch
    finally:
        runner.halt()
        assert executor.close()


def test_already_at_goal_succeeds_without_input(session: Any, tmp_path: Any, monkeypatch: pytest.MonkeyPatch) -> None:
    raw = prepare(session, tmp_path, monkeypatch)
    def track(*_: Any) -> Any:
        return SimpleNamespace(x=40., y=50., score=.9)
    monkeypatch.setattr(policy_tasks.tracking, "track", track)
    original = follow_runtime.FollowRun
    monkeypatch.setattr(policy_tasks, "FollowRun", lambda *args, **kwargs: original(*args, tracker=track, **kwargs))
    tasks = policy_tasks.PolicyNavigationTasks(session, generation=object(), is_current=lambda: True)
    with ThreadPoolExecutor(max_workers=1) as pool:
        result = pool.submit(tasks.execute, raw, threading.Event())
        deadline = time.monotonic() + 3
        while not result.done() and time.monotonic() < deadline:
            old = session._latest_frame
            session._latest_frame = SimpleNamespace(index=old.index + 1, ts=time.time(), image=old.image)
            time.sleep(.01)
        result.result(timeout=1)
    assert not session.controller.pointer_events
    assert not session._realtime_touches and not session._manual_touch
    assert not session._inputs._policy_navigation


def test_unsupported_channel_fails_without_input(session: Any, tmp_path: Any, monkeypatch: pytest.MonkeyPatch) -> None:
    raw = prepare(session, tmp_path, monkeypatch)
    session.controller.channel = "adb"
    monkeypatch.setattr(policy_tasks.tracking, "track", lambda *_: SimpleNamespace(x=10., y=50., score=.9))
    tasks = policy_tasks.PolicyNavigationTasks(session, generation=object(), is_current=lambda: True)
    with pytest.raises(RuntimeError, match="scrcpy"):
        tasks.execute(raw, threading.Event())
    assert not session.controller.pointer_events
    assert not session._realtime_touches and not session._inputs._policy_navigation


@pytest.mark.parametrize("change", ["waypoint_deleted", "metadata_changed"])
def test_metadata_changed_after_planning_prevents_first_input(
        session: Any, tmp_path: Any, monkeypatch: pytest.MonkeyPatch, change: str) -> None:
    raw = prepare(session, tmp_path, monkeypatch)
    observations = 0
    def track(*_: Any) -> Any:
        nonlocal observations
        observations += 1
        if observations == 2:
            # FollowRun's input-free preflight occurs after planning and guard capture.
            patch = {"waypoints": []} if change == "waypoint_deleted" else {"name": "changed navigation map"}
            store.save_patch(raw["map_id"], patch)
        return SimpleNamespace(x=10., y=50., score=.9)
    monkeypatch.setattr(policy_tasks.tracking, "track", track)
    original = follow_runtime.FollowRun
    monkeypatch.setattr(policy_tasks, "FollowRun", lambda *args, **kwargs: original(*args, tracker=track, **kwargs))
    tasks = policy_tasks.PolicyNavigationTasks(session, generation=object(), is_current=lambda: True)
    with ThreadPoolExecutor(max_workers=1) as pool:
        result = pool.submit(tasks.execute, raw, threading.Event())
        deadline = time.monotonic() + 3
        while not result.done() and time.monotonic() < deadline:
            old = session._latest_frame
            session._latest_frame = SimpleNamespace(index=old.index + 1, ts=time.time(), image=old.image)
            time.sleep(.01)
        with pytest.raises((RuntimeError, ValueError), match="地图或路点已变化"):
            result.result(timeout=1)
    assert observations >= 2
    assert not session.controller.pointer_events
    assert not session._realtime_touches and not session._manual_touch
    assert not session._inputs._policy_navigation
