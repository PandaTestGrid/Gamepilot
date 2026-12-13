"""Real continuous target monitor yields to raw manual intent after final release."""
from typing import Any

import pytest

from gamepilot.nav.input_reservation import is_reserved
from gamepilot.nav.target_runtime import TargetRun

from ..sessions.test_realtime_input import OWNER, touch
from .test_follow_runtime import wait_for
from .test_target_continuous import Tracker, config, push

pytest_plugins = ["tests.sessions.test_realtime_input"]


def test_raw_manual_stops_monitor_before_sending_down(session: Any) -> None:
    push(session, 1)
    run = TargetRun(session, session.device_id, config(), tracker_factory=Tracker)
    run.tracker.x = .8
    try:
        run.start()
        wait_for(lambda: any(owner == run.owner for owner, _ in session._realtime_touches))
        session.realtime_input(OWNER, touch("down"))
        assert not run.active
        assert not is_reserved(session.device_id, run.owner)
        events = session.controller.pointer_events
        manual_index = next(i for i, event in enumerate(events) if event[0] == "down" and event[2] == OWNER)
        assert any(event[0] == "up" and event[2] == run.owner for event in events[:manual_index])
        assert not any(event[0] == "down" and event[2] == run.owner for event in events[manual_index:])
        assert session._realtime_touches == {(OWNER, 0): 1}
    finally:
        run.stop()


def test_monitor_release_failure_blocks_raw_manual(session: Any, monkeypatch: pytest.MonkeyPatch) -> None:
    push(session, 1)
    run = TargetRun(session, session.device_id, config(), tracker_factory=Tracker)
    run.tracker.x = .8
    original = session.controller.touch_up
    try:
        run.start()
        wait_for(lambda: any(owner == run.owner for owner, _ in session._realtime_touches))

        def fail_up(*args: Any, **kwargs: Any) -> None:
            if kwargs.get("owner") == run.owner:
                raise ConnectionError("scrcpy UP failed")
            original(*args, **kwargs)

        monkeypatch.setattr(session.controller, "touch_up", fail_up)
        with pytest.raises(RuntimeError, match="手动输入已拒绝"):
            session.realtime_input(OWNER, touch("down"))
        assert run.active
        assert is_reserved(session.device_id, run.owner)
        assert not any(event[0] == "down" and event[2] == OWNER for event in session.controller.pointer_events)
    finally:
        monkeypatch.setattr(session.controller, "touch_up", original)
        run.stop()
