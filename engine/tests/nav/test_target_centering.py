"""Camera-only target centering never actuates the movement joystick."""
import pytest

from gamepilot.nav.target_runtime import TargetRun, parse_request

from .test_follow_runtime import Session, wait_for
from .test_target_runtime import Tracker, params

CAMERA = {"roi": [.6, .3, .3, .3]}


def config(**patch):
    return parse_request({"targetRoi": [.2, .2, .1, .1], "centerOnly": True,
                          "camera": CAMERA, **patch})


def assert_camera_only(session, run):
    assert all(event.get("pointerId") != 0 for _, event in session.events)
    assert run.snapshot()["pulseCount"] == 0
    assert not run._held
    assert session.events[-1][1] == {"type": "release"}


def forbidden(*args, **kwargs):
    raise AssertionError("centering must not use movement or heading perception")


def test_centering_defaults_optional_movement_and_deadline():
    parsed = config()
    assert parsed["centerOnly"] is True
    assert parsed["center"] is None
    assert parsed["radius"] is None
    assert parsed["maxSeconds"] == 10
    assert config(maxSeconds=100)["maxSeconds"] == 10
    assert config(maxSeconds=2)["maxSeconds"] == 2
    assert config(calibrated=False)["centerOnly"] is True
    assert not parse_request(params())["centerOnly"]
    assert parse_request(params())["maxSeconds"] == 120


@pytest.mark.parametrize("value", [None, 0, 1, "true", [], {}])
def test_center_only_boolean_is_strict(value):
    with pytest.raises(ValueError, match="centerOnly"):
        config(centerOnly=value)


@pytest.mark.parametrize("patch", [{"camera": None}, {"camera": {}},
                                  {"maxSeconds": True}, {"maxSeconds": 0},
                                  {"maxSeconds": 3601}, {"joystick": None}])
def test_centering_rejects_invalid_config(patch):
    with pytest.raises(ValueError):
        config(**patch)


def test_non_centering_still_requires_calibration_and_joystick():
    for patch in ({"centerOnly": False}, {"centerOnly": False, "calibrated": True}):
        with pytest.raises(ValueError):
            config(**patch)


@pytest.mark.parametrize("alignment_test", [False, True])
def test_already_centered_finishes_without_pulse_even_with_legacy_flag(alignment_test):
    session = Session()
    run = TargetRun(session, "centered", config(alignmentTest=alignment_test),
                    tracker_factory=Tracker, direction=forbidden)
    run._move = forbidden
    run.start()
    wait_for(lambda: not run.active)
    snapshot = run.snapshot()
    assert snapshot["state"] == "aligned"
    assert snapshot["error"] is None
    assert snapshot["observation"]["found"] is True
    assert snapshot["cameraSteps"] == 0
    assert snapshot["heading"] is None
    assert_camera_only(session, run)


def test_off_center_camera_drag_then_fresh_centered_frame_finishes():
    class Recenters(Tracker):
        positions = iter([.8, .5])

        def match(self, image):
            return {**super().match(image), "x": next(self.positions)}

    session = Session()
    run = TargetRun(session, "recentering", config(), tracker_factory=Recenters,
                    direction=forbidden)
    run._move = forbidden
    run.start()
    try:
        wait_for(lambda: run.snapshot()["state"] == "centering")
        assert run.active
        assert [event["phase"] for _, event in session.events if event["type"] == "touch"] == ["down", "move", "up"]
        assert {event["pointerId"] for _, event in session.events if event["type"] == "touch"} == {1}
        session.push(2)
        wait_for(lambda: not run.active)
        assert run.snapshot()["state"] == "aligned"
        assert run.snapshot()["cameraSteps"] == 1
        assert_camera_only(session, run)
    finally:
        run.stop()


def test_centering_does_not_load_or_observe_profile_heading_or_depth(monkeypatch):
    from gamepilot.nav import facing, perception_store, raw_arrow_matcher, tracking

    monkeypatch.setattr(perception_store, "load_profile", forbidden)
    monkeypatch.setattr(raw_arrow_matcher, "observe", forbidden)
    monkeypatch.setattr(facing, "detect_facing", forbidden)
    monkeypatch.setattr(tracking, "track", forbidden)
    session = Session()
    run = TargetRun(session, "independent-centering",
                    config(perceptionMapId="missing-profile", facing={"roi": [0, 0, .2, .2]},
                           avoidance={"backend": "cpu"}),
                    tracker_factory=Tracker, guard_factory=forbidden, direction=forbidden)
    run._move = forbidden
    assert run._profile is None
    assert run.guard is None
    run.start()
    wait_for(lambda: not run.active)
    assert run.snapshot()["state"] == "aligned"
    assert run.snapshot()["heading"] is None
    assert_camera_only(session, run)


@pytest.mark.parametrize("reason", ["lost", "stale", "camera-limit", "timeout"])
def test_centering_failures_never_move(reason):
    session = Session()
    clock = [1.]

    class Fails(Tracker):
        def match(self, image):
            if reason == "stale":
                session._latest_frame.ts -= 1
            return {**super().match(image), "found": reason != "lost",
                    "x": .8 if reason == "camera-limit" else .5}

    run = TargetRun(session, "centering-failure", config(), tracker_factory=Fails,
                    clock=lambda: clock[0])
    if reason == "camera-limit":
        run._camera_steps = 24
    if reason == "timeout":
        clock[0] = 11.
        run.heartbeat()
    run.start()
    wait_for(lambda: not run.active)
    assert run.snapshot()["state"] == ("error" if reason == "camera-limit" else reason)
    assert_camera_only(session, run)


def test_centering_stop_releases_without_movement():
    class OffCenter(Tracker):
        def match(self, image):
            return {**super().match(image), "x": .8}

    session = Session()
    run = TargetRun(session, "centering-stop", config(), tracker_factory=OffCenter)
    run.start()
    wait_for(lambda: run.snapshot()["state"] == "centering")
    assert run.stop()["state"] == "stopped"
    assert_camera_only(session, run)
