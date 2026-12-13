"""Disconnect cleanup uses real DeviceSession input and owner reservations."""
import threading

import pytest

from gamepilot.nav.follow_runtime import FollowManager
from gamepilot.nav.input_reservation import _RESERVATIONS, claim, release
from gamepilot.nav.target_runtime import TargetManager

from ..sessions.test_mapped_actions import profile
from ..sessions.test_realtime_input import OTHER
from .test_follow_runtime import params as follow_params
from .test_follow_runtime import pose, wait_for
from .test_target_continuous import push
from .test_target_runtime import Tracker, params

pytest_plugins = ["tests.sessions.test_realtime_input"]


def begin(session, *, centered=False, tracker=Tracker):
    push(session, 1)
    manager = TargetManager(tracker_factory=tracker)
    request = ({"centerOnly": True, "continuousCenter": True,
                "targetRoi": [.2, .2, .1, .1], "keyboardMapping": profile()}
               if centered else params())
    status = manager.start(session, session.device_id, request)
    run = manager.get(status["runId"])
    wait_for(lambda: run.snapshot()["state"] == ("centered" if centered else "following"))
    if not centered:
        wait_for(lambda: bool(session._realtime_touches))
    return manager, run


@pytest.mark.parametrize("centered", [False, True])
@pytest.mark.parametrize("explicit_stop", [False, True])
def test_closed_target_releases_reservation_and_repeated_stop_preserves_new_owner(
    session, centered, explicit_stop,
):
    manager, run = begin(session, centered=centered)
    controller = session.controller
    try:
        assert _RESERVATIONS[session.device_id][run.owner] == ("camera" if centered else "exclusive")
        session.stop()  # Real disconnect: physical release, transport close, frame cleared.
        assert not session._realtime_touches
        if not centered:
            assert any(event[0] == "up" and event[2] == run.owner for event in controller.pointer_events)
        if explicit_stop:
            assert run.stop()["active"] is False
        else:
            run._thread.join(timeout=1)
            assert not run._thread.is_alive()
            assert not run.active
        assert not run._held
        assert run._timer is None
        assert run.owner not in _RESERVATIONS.get(session.device_id, {})

        # A reconnect/new run may now own the same device. Old stop only removes
        # its own reservation, never all owners of that device.
        claim(session.device_id, OTHER)
        for _ in range(2):
            assert run.stop()["active"] is False
            assert _RESERVATIONS[session.device_id] == {OTHER: "exclusive"}
    finally:
        manager.shutdown()
        release(session.device_id, OTHER)


def test_open_session_failed_up_retains_target_until_retry(session, monkeypatch):
    manager, run = begin(session)
    original_up = session.controller.touch_up

    def fail_up(**kwargs):
        raise ConnectionError("temporary UP failure")

    monkeypatch.setattr(session.controller, "touch_up", fail_up)
    try:
        result = run.stop()
        assert not run._thread.is_alive()
        assert result["active"] is True
        assert result["state"] == "error"
        assert "temporary UP failure" in result["error"]
        assert session._realtime_touches == {(run.owner, 0): 1}
        assert _RESERVATIONS[session.device_id] == {run.owner: "exclusive"}
        with pytest.raises(ValueError):
            claim(session.device_id, OTHER)
        monkeypatch.setattr(session.controller, "touch_up", original_up)
        assert run.stop()["active"] is False
        assert not session._realtime_touches
        assert run.owner not in _RESERVATIONS.get(session.device_id, {})
    finally:
        monkeypatch.setattr(session.controller, "touch_up", original_up)
        manager.shutdown()


def test_stop_observes_successful_worker_release_after_initial_failed_up(session, monkeypatch):
    entered, resume = threading.Event(), threading.Event()

    class Stalled(Tracker):
        calls = 0

        def match(self, image):
            self.calls += 1
            if self.calls > 1:
                entered.set()
                assert resume.wait(2)
            return super().match(image)

    manager, run = begin(session, tracker=Stalled)
    original_up = session.controller.touch_up
    attempts = []

    def fail_once(**kwargs):
        attempts.append(kwargs)
        if len(attempts) == 1:
            resume.set()
            raise ConnectionError("first UP failed")
        original_up(**kwargs)

    try:
        push(session, 2)
        assert entered.wait(1)
        monkeypatch.setattr(session.controller, "touch_up", fail_once)
        assert run.stop()["active"] is False
        assert not run._thread.is_alive()
        assert len(attempts) == 2
        assert not session._realtime_touches
        assert run.owner not in _RESERVATIONS.get(session.device_id, {})
    finally:
        resume.set()
        monkeypatch.setattr(session.controller, "touch_up", original_up)
        manager.shutdown()


def test_follow_disconnect_comparison_releases_only_its_reservation(session):
    push(session, 1)
    manager = FollowManager(tracker=lambda *args: pose())
    status = manager.start(session, session.device_id, session._latest_frame.image, follow_params())
    run = manager.get(status["runId"])
    try:
        push(session, 2)
        wait_for(lambda: bool(session._realtime_touches))
        session.stop()
        assert run.stop()["active"] is False
        assert not session._realtime_touches
        claim(session.device_id, OTHER)
        assert run.stop()["active"] is False
        assert _RESERVATIONS[session.device_id] == {OTHER: "exclusive"}
    finally:
        manager.shutdown()
        release(session.device_id, OTHER)
