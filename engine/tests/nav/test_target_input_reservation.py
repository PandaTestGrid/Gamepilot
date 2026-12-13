"""Target camera uses its outer reservation; manual mapping owns only its holds."""
import pytest

from gamepilot.nav.input_reservation import _RESERVATIONS, claim, release
from gamepilot.nav.target_runtime import TargetRun

from ..sessions.test_mapped_actions import profile
from ..sessions.test_realtime_input import OTHER, OWNER
from .test_target_continuous import Tracker, config, push

pytest_plugins = ["tests.sessions.test_realtime_input"]


@pytest.mark.parametrize("manual_first", [False, True])
def test_camera_mapping_does_not_reclaim_or_downgrade_target_reservation(session, manual_first):
    push(session, 1)
    run = TargetRun(session, session.device_id, config(), tracker_factory=Tracker)
    # Keep execution deterministic while exercising the real start reservation and
    # production mapped actions/InputService. Camera ticks are tested separately.
    run._thread.start = lambda: None
    try:
        if manual_first:
            session.mapping.action(OWNER, profile(), "w", "down")
        run.start()
        mapping = run.config["keyboardMapping"]
        session.mapping.action(run.owner, mapping, "arrowright", "down", reserve=False)
        session.mapping._tick(session.mapping._timer)
        assert _RESERVATIONS[session.device_id][run.owner] == "camera"
        assert (run.owner, 9) in session._realtime_touches
        if not manual_first:
            session.mapping.action(OWNER, profile(), "w", "down")
        session.mapping.action(OWNER, profile(), "space", "down")
        held = {identity: slot for identity, slot in session._realtime_touches.items() if identity[0] == OWNER}
        with pytest.raises(ValueError):
            session.mapping.action(OWNER, profile(), "arrowright", "down")
        # The UP for a rejected camera DOWN must neither drop manual contacts nor
        # replace the target's camera role. Manual controls remain mapped-only.
        session.mapping.action(OWNER, profile(), "arrowright", "up")
        assert _RESERVATIONS[session.device_id] == {run.owner: "camera", OWNER: "mapped"}
        assert {identity: slot for identity, slot in session._realtime_touches.items() if identity[0] == OWNER} == held
        session.mapping.release(run.owner)
        assert _RESERVATIONS[session.device_id][run.owner] == "camera"
        assert session._realtime_touches == held
        run.stop()
        assert _RESERVATIONS[session.device_id] == {OWNER: "mapped"}
        with pytest.raises(ValueError):
            claim(session.device_id, OTHER)
    finally:
        run.stop()
        session.mapping.release(OWNER)
        release(session.device_id, OTHER)


def test_manual_camera_up_downgrades_only_its_own_reservation(session):
    push(session, 1)
    session.mapping.action(OWNER, profile(), "w", "down")
    session.mapping.action(OWNER, profile(), "arrowright", "down")
    assert _RESERVATIONS[session.device_id][OWNER] == "exclusive"
    try:
        with pytest.raises(ValueError):
            claim(session.device_id, OTHER, role="camera")
        session.mapping.action(OWNER, profile(), "arrowright", "up")
        assert _RESERVATIONS[session.device_id][OWNER] == "mapped"
        claim(session.device_id, OTHER, role="camera")
        # Repeated non-camera UP cannot claim/release the compatible camera owner.
        session.mapping.action(OWNER, profile(), "space", "up")
        assert _RESERVATIONS[session.device_id] == {OWNER: "mapped", OTHER: "camera"}
        with pytest.raises(ValueError):
            session.mapping.action(OWNER, profile(), "arrowright", "down")
        session.mapping.action(OWNER, profile(), "space", "down")
        assert len([identity for identity in session._realtime_touches if identity[0] == OWNER]) == 2
    finally:
        session.mapping.release(OWNER)
        release(session.device_id, OTHER)
