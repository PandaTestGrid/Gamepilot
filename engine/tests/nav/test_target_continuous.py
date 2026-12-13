"""Persistent camera centering and real mapped/low-level input owner isolation."""
import time
from types import SimpleNamespace

import numpy as np
import pytest

from gamepilot.nav.input_reservation import claim, release
from gamepilot.nav.target_runtime import TargetRun, parse_request

from ..sessions.test_mapped_actions import profile
from ..sessions.test_realtime_input import OTHER, OWNER
from .test_follow_runtime import wait_for

pytest_plugins = ["tests.sessions.test_realtime_input"]


def config(**patch):
    return parse_request({"centerOnly": True, "continuousCenter": True,
                          "targetRoi": [.2, .2, .1, .1], "keyboardMapping": profile(), **patch})


def push(session, index):
    session._latest_frame = SimpleNamespace(index=index, image=np.zeros((200, 400, 3), np.uint8), ts=time.time())


class Tracker:
    x = .5
    found = True
    calls = 0

    def __init__(self, *args, **kwargs):
        pass

    def match(self, image):
        self.calls += 1
        return {"found": self.found, "x": self.x, "y": .3}


@pytest.mark.parametrize("value", [None, 0, 1, "true", [], {}])
def test_continuous_boolean_strict(value):
    with pytest.raises(ValueError, match="continuousCenter"):
        config(continuousCenter=value)


def test_continuous_requires_center_only_and_validates_deadline():
    with pytest.raises(ValueError, match="centerOnly"):
        config(centerOnly=False)
    for value in (0, True, float("inf"), 3601):
        with pytest.raises(ValueError, match="maxSeconds"):
            config(maxSeconds=value)
    assert config(continuousCenter=False)["continuousCenter"] is False


def test_centered_drift_correction_fresh_frames_and_no_deadline(session):
    push(session, 1)
    clock = [1.]
    run = TargetRun(session, session.device_id, config(maxSeconds=1), tracker_factory=Tracker,
                    clock=lambda: clock[0])
    try:
        run.start()
        wait_for(lambda: run.snapshot()["state"] == "centered")
        assert run.active
        assert run.tracker.calls == 1
        # More than the old lifetime cap is permitted after a centered episode.
        run._camera_steps = 24
        clock[0] = 100.
        run.heartbeat()
        run.tracker.x = .8
        push(session, 2)
        wait_for(lambda: run.snapshot()["state"] == "centering")
        assert run.snapshot()["cameraSteps"] == 25
        assert run.tracker.calls == 2
        run.tracker.x = .5
        push(session, 3)
        wait_for(lambda: run.snapshot()["state"] == "centered")
        assert run.active
        assert run.snapshot()["pulseCount"] == 0
        assert not any(owner == run.owner and pointer == 0 for owner, pointer in session._realtime_touches)
    finally:
        run.stop()
    assert not session._realtime_touches


@pytest.mark.parametrize("ending", ["stop", "heartbeat", "stale", "lost"])
def test_manual_movement_buttons_coexist_and_cleanup_scoped(session, ending):
    push(session, 1)
    clock = [1.]
    # Starting with mapped movement already down is supported too.
    session.mapping.action(OWNER, profile(), "w", "down")
    run = TargetRun(session, session.device_id, config(), tracker_factory=Tracker, clock=lambda: clock[0])
    try:
        run.start()
        wait_for(lambda: run.snapshot()["state"] == "centered")
        session.mapping.action(OWNER, profile(), "space", "down")
        held = {identity: slot for identity, slot in session._realtime_touches.items() if identity[0] == OWNER}
        assert len(held) == 2
        # Reject camera without disturbing the existing manual holds.
        with pytest.raises(ValueError):
            session.mapping.action(OWNER, profile(), "arrowright", "down")
        session.mapping.action(OWNER, profile(), "arrowright", "up")
        assert {identity: slot for identity, slot in session._realtime_touches.items() if identity[0] == OWNER} == held
        with pytest.raises(ValueError):
            claim(session.device_id, OTHER)
        with pytest.raises(ValueError):
            session.realtime_input(OTHER, {"type": "touch", "phase": "down", "pointerId": 4, "x": .7, "y": .5})
        # Correct while manual fingers remain down. Production InputService assigns
        # distinct physical slots even though logical slots are owner-scoped.
        run.tracker.x = .8
        push(session, 2)
        wait_for(lambda: any(identity[0] == run.owner for identity in session._realtime_touches))
        assert len(set(session._realtime_touches.values())) == len(session._realtime_touches)
        if ending == "stop":
            run.stop()
        elif ending == "heartbeat":
            clock[0] += 1.
        elif ending == "stale":
            session._latest_frame.ts -= 2
        else:
            run.tracker.found = False
            wait_for(lambda: run.snapshot()["state"] == "centering")
            push(session, 3)
        wait_for(lambda: not run.active)
        assert run.snapshot()["state"] == {"stop": "stopped", "heartbeat": "stopped", "stale": "error", "lost": "lost"}[ending]
        assert session._realtime_touches == held
        assert OWNER in session.mapping._holds
        assert run.owner not in session.mapping._holds
        # Releasing continuous ownership must not discard the manual reservation.
        with pytest.raises(ValueError):
            claim(session.device_id, OTHER)
        session.mapping.action(OWNER, profile(), "space", "up")
        session.mapping.action(OWNER, profile(), "w", "up")
        claim(session.device_id, OTHER)
    finally:
        run.stop()
        session.mapping.release(OWNER)
        release(session.device_id, OTHER)


@pytest.mark.parametrize('reason,state', [('low_confidence', 'searching'), ('ambiguous', 'ambiguous'),
                                         ('resolution_changed', 'lost')])
def test_uncertainty_releases_only_camera_and_can_resume(session, reason, state):
    class Uncertain(Tracker):
        failure = None
        def match(self, image):
            if self.failure:
                self.calls += 1
                return {'found': False, 'reason': self.failure}
            return super().match(image)

    push(session, 1)
    session.mapping.action(OWNER, profile(), 'w', 'down')
    run = TargetRun(session, session.device_id, config(), tracker_factory=Uncertain)
    try:
        run.start()
        wait_for(lambda: run.snapshot()['state'] == 'centered')
        run.tracker.x = .8
        push(session, 2)
        wait_for(lambda: run.snapshot()['state'] == 'centering')
        run.tracker.failure = reason
        push(session, 3)
        wait_for(lambda: run.snapshot()['state'] == state)
        assert all(owner != run.owner for owner, _ in session._realtime_touches)
        assert OWNER in session.mapping._holds
        steps, calls = run.snapshot()['cameraSteps'], run.tracker.calls
        if reason == 'resolution_changed':
            wait_for(lambda: not run.active)
        else:
            assert run.active
            time.sleep(.08)
            assert run.tracker.calls == calls
            assert run.snapshot()['cameraSteps'] == steps
            run.tracker.failure = None
            run.tracker.x = .5
            push(session, 4)
            wait_for(lambda: run.snapshot()['state'] == 'centered')
            assert run.active and run.snapshot()['error'] is None
    finally:
        run.stop()
        session.mapping.release(OWNER)


def test_no_progress_remains_bounded(session):
    push(session, 1)
    run = TargetRun(session, session.device_id, config(), tracker_factory=Tracker)
    run.tracker.x = .8
    try:
        run.start()
        for index in range(2, 5):
            wait_for(lambda index=index: run.snapshot()["cameraSteps"] == index - 1 and run.snapshot()["state"] == "centering")
            # The next image must arrive after the camera gesture has completed;
            # frames captured during a correction are intentionally discarded.
            time.sleep(.1)
            run.heartbeat()
            push(session, index)
        wait_for(lambda: not run.active)
        assert "无进展" in run.snapshot()["error"]
        assert run.snapshot()["cameraSteps"] == 3
        assert not session._realtime_touches
    finally:
        run.stop()
