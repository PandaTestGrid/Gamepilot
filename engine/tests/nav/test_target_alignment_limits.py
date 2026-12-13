"""Alignment limits and profile loading fail closed with fake sessions."""
import pytest

from gamepilot.nav.target_runtime import TargetRun

from .test_follow_runtime import Session, wait_for
from .test_target_alignment import config
from .test_target_runtime import Tracker


@pytest.mark.parametrize("limit", ["camera", "pulse"])
def test_alignment_input_caps(limit):
    class OffCenter(Tracker):
        def match(self, image):
            return {**super().match(image), "x": .8}

    session = Session()
    run = TargetRun(session, "alignment-limit", config(),
                    tracker_factory=OffCenter if limit == "camera" else Tracker)
    run._camera_steps = 24 if limit == "camera" else 0
    run._pulses = 8 if limit == "pulse" else 0
    run.start()
    wait_for(lambda: not run.active)
    assert run.snapshot()["state"] == "error"
    assert "上限" in run.snapshot()["error"]
    assert all(event["type"] == "release" for _, event in session.events)


def test_frames_captured_during_pulse_cannot_confirm_alignment():
    session = Session()
    run = TargetRun(session, "alignment-freshness", config(), tracker_factory=Tracker)
    run.start()
    try:
        wait_for(lambda: run._held)
        session.push(2)
        wait_for(lambda: run.snapshot()["state"] == "verifying")
        assert run.active
        assert run.snapshot()["observation"] is not None
        session.push(3)
        wait_for(lambda: not run.active)
        assert run.snapshot()["state"] == "aligned"
        assert run.snapshot()["pulseCount"] == 1
    finally:
        run.stop()


def test_alignment_deadline_cannot_be_extended_by_heartbeat():
    session = Session()
    clock = [1.]
    run = TargetRun(session, "alignment-deadline", config(maxSeconds=100),
                    tracker_factory=Tracker, clock=lambda: clock[0])
    clock[0] = 11.
    run.heartbeat()
    run.start()
    wait_for(lambda: not run.active)
    assert run.snapshot()["state"] == "timeout"
    assert not run.snapshot()["pulseCount"]
    assert all(event["type"] == "release" for _, event in session.events)


@pytest.mark.parametrize("message", ["地图不存在", "profile: invalid JSON"])
def test_missing_or_invalid_saved_profile_rejects_before_input(monkeypatch, message):
    from gamepilot.nav import perception_store

    def fail(key):
        raise ValueError(message)

    monkeypatch.setattr(perception_store, "load_profile", fail)
    session = Session()
    with pytest.raises(ValueError, match=message):
        TargetRun(session, "alignment-profile", config(perceptionMapId="saved-map"), tracker_factory=Tracker)
    assert not session.events
