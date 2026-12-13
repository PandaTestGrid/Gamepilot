"""Screen-marker alignment uses fake frames and input, never map localization."""
import time

import pytest

from gamepilot.nav.target_runtime import TargetRun, parse_request

from .test_follow_runtime import Session, wait_for
from .test_target_runtime import Tracker, params

CAMERA = {"roi": [.6, .3, .3, .3]}


def config(**patch):
    return parse_request(params(alignmentTest=True, camera=CAMERA, **patch))


def begin(tracker=Tracker, **patch):
    session = Session()
    run = TargetRun(session, "alignment-test", config(**patch), tracker_factory=tracker)
    run.start()
    return session, run


def test_alignment_config_is_optional_strict_and_bounded():
    assert not parse_request(params())["alignmentTest"]
    assert config()["maxSeconds"] == 10
    assert config(maxSeconds=100)["maxSeconds"] == 10
    assert config(maxSeconds=2)["maxSeconds"] == 2
    for patch in ({"alignmentTest": 1}, {"alignmentTest": True}, {"perceptionMapId": ""},
                  {"perceptionMapId": None}, {"perceptionMapId": 3}):
        with pytest.raises(ValueError):
            parse_request(params(**patch))


def test_centered_pulses_once_releases_then_requires_fresh_frame():
    session, run = begin()
    try:
        wait_for(lambda: run.snapshot()["state"] == "verifying")
        assert not run._held
        assert run.active
        assert run.snapshot()["pulseCount"] == 1
        assert session.events[-1][1]["type"] == "release"
        session.push(2)
        wait_for(lambda: not run.active)
        assert run.snapshot()["state"] == "aligned"
        assert sum(e.get("phase") == "move" for _, e in session.events) == 1
    finally:
        run.stop()


def test_post_pulse_drift_resumes_camera_before_another_pulse():
    class Drifts(Tracker):
        positions = iter([.5, .8, .5, .5])

        def match(self, image):
            return {**super().match(image), "x": next(self.positions)}

    session, run = begin(Drifts)
    try:
        wait_for(lambda: run.snapshot()["state"] == "verifying")
        session.push(2)
        wait_for(lambda: run.snapshot()["state"] == "centering")
        assert run.snapshot()["pulseCount"] == 1
        session.push(3)
        wait_for(lambda: run.snapshot()["pulseCount"] == 2)
        wait_for(lambda: run.snapshot()["state"] == "verifying")
        session.push(4)
        wait_for(lambda: not run.active)
        assert run.snapshot()["state"] == "aligned"
        assert run.snapshot()["cameraSteps"] == 1
    finally:
        run.stop()


def test_pulse_releases_on_stop_and_input_failure():
    session, run = begin()
    wait_for(lambda: run._held)
    run.stop()
    assert session.events[-1][1]["type"] == "release"
    assert not run._held
    session = Session()
    session.fail_move = True
    run = TargetRun(session, "alignment-failure", config(), tracker_factory=Tracker)
    run.start()
    wait_for(lambda: not run.active)
    assert run.snapshot()["state"] == "error"
    assert session.events[-1][1]["type"] == "release"


def profile(monkeypatch):
    from gamepilot.nav import perception_store
    saved = {"roi": [0, 0, .2, .2], "activeTargetId": "arrow",
             "targets": [{"id": "arrow", "samples": [object()]}]}
    calls = []
    monkeypatch.setattr(perception_store, "load_profile", lambda key: calls.append(key) or saved)
    return saved, calls


@pytest.mark.parametrize("status", ["ambiguous", "not_found", "unconfigured"])
def test_saved_profile_failure_never_inputs(monkeypatch, status):
    from gamepilot.nav import raw_arrow_matcher
    profile(monkeypatch)
    monkeypatch.setattr(raw_arrow_matcher, "observe", lambda *args: {"status": status})
    session, run = begin(perceptionMapId="saved-map")
    wait_for(lambda: not run.active)
    assert run.snapshot()["state"] == "error"
    assert all(e["type"] == "release" for _, e in session.events)


def test_saved_raw_profile_overrides_legacy_heading_and_never_localizes(monkeypatch):
    from gamepilot.nav import facing, raw_arrow_matcher, tracking
    saved, loads = profile(monkeypatch)
    observations = []

    def observe(image, actual):
        assert actual is saved
        assert image.shape[:2] == (40, 80)
        observations.append(actual)
        return {"status": "matched", "selected": {"angle": 123}}

    def forbidden(*args, **kwargs):
        pytest.fail("saved profile must not use localization or legacy facing")

    monkeypatch.setattr(raw_arrow_matcher, "observe", observe)
    monkeypatch.setattr(tracking, "track", forbidden)
    monkeypatch.setattr(facing, "detect_facing", forbidden)
    session, run = begin(perceptionMapId="saved-map", facing={"roi": [0, 0, .2, .2]})
    try:
        wait_for(lambda: run.snapshot()["state"] == "verifying")
        session.push(2)
        wait_for(lambda: not run.active)
        assert run.snapshot()["heading"] == 123
        assert run.snapshot()["state"] == "aligned"
        assert loads == ["saved-map"]
        assert len(observations) == 2
    finally:
        run.stop()


def test_empty_saved_profile_rejects_before_input(monkeypatch):
    saved, _ = profile(monkeypatch)
    saved["targets"] = []
    session = Session()
    with pytest.raises(ValueError, match="参考"):
        TargetRun(session, "alignment-empty", config(perceptionMapId="saved-map"), tracker_factory=Tracker)
    assert not session.events


def test_fresh_frame_wait_still_obeys_heartbeat():
    session, run = begin()
    wait_for(lambda: run.snapshot()["state"] == "verifying")
    wait_for(lambda: not run.active)
    assert run.snapshot()["state"] in ("stopped", "error")
    assert session.events[-1][1]["type"] == "release"


def test_stale_tracker_result_does_not_pulse():
    class Slow(Tracker):
        def match(self, image):
            time.sleep(.85)
            return super().match(image)

    session, run = begin(Slow)
    wait_for(lambda: not run.active)
    assert run.snapshot()["state"] == "stale"
    assert all(e["type"] == "release" for _, e in session.events)
