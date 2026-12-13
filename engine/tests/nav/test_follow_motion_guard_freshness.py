"""A slow native-mask safety check must not authorize stale input."""
from gamepilot.nav.follow_runtime import FollowManager

from .test_follow_runtime import Session, params, pose, wait_for


def test_motion_guard_expiring_frame_stops_without_touch():
    session = Session()

    def guard(current, target):
        session._latest_frame.ts -= 1

    manager = FollowManager(tracker=lambda *args: pose())
    status = manager.start(session, "d", session.image, params(), motion_guard=guard)
    run = manager.get(status["runId"])
    session.push(2)
    wait_for(lambda: not run.active)
    assert run.snapshot()["state"] == "stale"
    assert all(event["type"] == "release" for _, event in session.events)
    manager.shutdown()
