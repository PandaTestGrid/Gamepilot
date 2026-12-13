"""Target centering uses the same executor and physical direction as manual keys."""
import time

import pytest

from gamepilot.nav.target_runtime import TargetRun, parse_request
from gamepilot.sessions.mapped_actions import MappedActions

from .test_follow_runtime import Session, wait_for


def profile():
    return {"joystick": {"enabled": False, "centerX": .2, "centerY": .7, "radius": .1},
            "camera": {"centerX": .7, "centerY": .5,
                       "keys": {"left": "j", "right": "l", "up": "i", "down": "k"}}}


@pytest.mark.parametrize("x,sign", [(.8, 1), (.2, -1)])
def test_center_only_mapping_same_camera_direction_and_scoped_release(x, sign):
    class Tracker:
        def __init__(self, *args, **kwargs):
            pass

        def match(self, image):
            return {"found": True, "x": x, "y": .3}

    session = Session()
    session.device_id = "mapping-target"
    session.mapping = MappedActions(session)
    config = parse_request({"centerOnly": True, "targetRoi": [.2, .2, .1, .1], "keyboardMapping": profile()})
    run = TargetRun(session, session.device_id, config, tracker_factory=Tracker)
    try:
        run.start()
        wait_for(lambda: run.snapshot()["state"] == "centering")
        moves = [event for _, event in session.events if event.get("pointerId") == 9 and event.get("phase") == "move"]
        assert moves
        assert (moves[0]["x"] - .7) * sign > 0
        assert all(event.get("pointerId", 9) == 9 for _, event in session.events)
        assert not session.mapping._holds
        assert {owner for owner, _ in session.events} == {run.owner}
    finally:
        run.stop()
        session.mapping.close()
    count = len(session.events)
    time.sleep(.06)
    assert len(session.events) == count


def test_center_mapping_requires_camera_and_preserves_legacy():
    request = {"centerOnly": True, "targetRoi": [.2, .2, .1, .1]}
    with pytest.raises(ValueError, match="camera"):
        parse_request({**request, "keyboardMapping": {"joystick": profile()["joystick"]}})
    assert parse_request({**request, "keyboardMapping": profile()})["camera"] is None
