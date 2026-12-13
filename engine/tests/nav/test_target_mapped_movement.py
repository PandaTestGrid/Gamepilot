"""Target movement delegates physical keys and geometry to the shared executor."""
import math
import threading
from unittest.mock import Mock

import pytest

from gamepilot.nav.target_runtime import TargetRun, parse_request
from gamepilot.sessions.mapped_actions import MappedActions

from .test_follow_runtime import Session, wait_for
from .test_target_runtime import Tracker


def profile(enabled=True):
    return {"joystick": {"enabled": enabled, "centerX": .3, "centerY": .65, "radius": .12,
                         "keys": {"up": "t", "left": "f", "down": "g", "right": "h"}},
            "camera": {"centerX": .7, "centerY": .5},
            "buttons": [{"key": "e", "x": .8, "y": .8}]}


def request(**patch):
    return {"targetRoi": [.2, .2, .1, .1], "calibrated": True,
            "keyboardMapping": profile(), **patch}


@pytest.fixture
def mapped_run():
    session = Session()
    session.device_id = "target-mapped-movement"
    session.mapping = MappedActions(session)
    original_touch = session.mapping._touch
    original_input = session.realtime_input
    executing = [False]

    def mapped_touch(*args):
        executing[0] = True
        try:
            return original_touch(*args)
        finally:
            executing[0] = False

    def checked_input(owner, event):
        if event.get("pointerId") == 0:
            assert executing[0], "target must not send direct pointer-0 touches"
        return original_input(owner, event)

    session.mapping._touch = mapped_touch
    session.realtime_input = checked_input
    session.mapping.action = Mock(wraps=session.mapping.action)
    session.mapping.heartbeat = Mock(wraps=session.mapping.heartbeat)
    session.mapping.release = Mock(wraps=session.mapping.release)
    run = TargetRun(session, session.device_id, parse_request(request()), tracker_factory=Tracker)
    try:
        yield session, run
    finally:
        run.stop()
        session.mapping.close()


def test_mapping_requires_enabled_movement_but_center_only_does_not():
    with pytest.raises(ValueError, match="joystick"):
        parse_request(request(keyboardMapping=profile(False)))
    assert parse_request(request(centerOnly=True, keyboardMapping=profile(False)))["centerOnly"]
    assert parse_request(request())["center"] is None
    with pytest.raises(ValueError, match="joystick"):
        parse_request({"targetRoi": [.2, .2, .1, .1], "calibrated": True})


@pytest.mark.parametrize("dx,dy,keys,vector", [
    (0, -.01, {"t"}, (0, -1)), (0, .2, {"g"}, (0, 1)),
    (-.1, 0, {"f"}, (-1, 0)), (.1, 0, {"h"}, (1, 0)),
    (.01, -.8, {"h", "t"}, (1 / math.sqrt(2), -1 / math.sqrt(2))),
])
def test_custom_keys_and_shared_normalized_geometry(mapped_run, dx, dy, keys, vector):
    session, run = mapped_run
    # No frame geometry or legacy center/radius is available on the mapped path.
    run._move(None, dx, dy)
    assert run._movement_keys == keys
    assert run._held
    assert {call.args[2] for call in session.mapping.action.call_args_list} == keys
    assert all(call.args[3] == "down" and call.kwargs == {"reserve": False}
               for call in session.mapping.action.call_args_list)
    event = session.events[-1][1]
    assert event["phase"] == "move"
    assert event["x"] == pytest.approx(.3 + vector[0] * .12)
    assert event["y"] == pytest.approx(.65 + vector[1] * .12)
    assert {owner for owner, _ in session.events} == {run.owner}


def test_repeat_renews_both_leases_without_duplicate_keydown(mapped_run):
    session, run = mapped_run
    run._move(None, 0, -1)
    first_timer = run._timer
    deadline = session.mapping._holds[run.owner].deadline
    count = len(session.events)
    run._move(None, 0, -.1)
    assert session.mapping.action.call_count == 1
    assert session.mapping.heartbeat.call_count == 2
    assert session.mapping._holds[run.owner].deadline >= deadline
    assert run._timer is not first_timer
    assert first_timer.finished.is_set()
    assert len(session.events) == count


def test_turn_and_zero_only_release_movement_keys(mapped_run):
    session, run = mapped_run
    mapping = run.config["keyboardMapping"]
    session.mapping.action(run.owner, mapping, "e", "down", reserve=False)
    run._move(None, -1, -1)
    session.mapping.action.reset_mock()
    run._move(None, 1, -1)
    assert [(call.args[2], call.args[3]) for call in session.mapping.action.call_args_list] == [
        ("f", "up"), ("h", "down")]
    session.mapping.release.reset_mock()
    run._move(None, 0, 0)
    assert not run._movement_keys
    assert not run._held
    assert run._timer is None
    assert session.mapping._holds[run.owner].keys == {"e"}
    session.mapping.release.assert_not_called()
    assert not any(event["type"] == "release" for _, event in session.events)
    run.stop()
    assert not session.mapping._holds
    assert session.events[-1][1] == {"type": "release"}


def test_own_watchdog_clears_mapped_keys_and_stop_prevents_recreation(mapped_run):
    session, run = mapped_run
    run._move(None, 0, -1, lease=.03)
    wait_for(lambda: not run._held)
    assert not run._movement_keys
    assert not session.mapping._holds
    assert run._timer is None
    assert session.events[-1][1] == {"type": "release"}
    run.stop()
    count = len(session.events)
    run._move(None, 1, 0)
    assert len(session.events) == count


def test_stalled_tracker_watchdog_and_stop(mapped_run):
    session, run = mapped_run
    started, resume = threading.Event(), threading.Event()

    class Stalls(Tracker):
        count = 0

        def match(self, image):
            self.count += 1
            if self.count > 1:
                started.set()
                resume.wait(3)
            return super().match(image)

    run.tracker = Stalls()
    run.start()
    try:
        wait_for(lambda: run._held)
        session.push(2)
        assert started.wait(1)
        wait_for(lambda: not run._held)
        assert not run._movement_keys
        assert not session.mapping._holds
        assert session.events[-1][1] == {"type": "release"}
    finally:
        resume.set()
        run.stop()
    assert not run.active
