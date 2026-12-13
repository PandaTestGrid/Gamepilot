"""Raw manual intent stops navigation outside input locks, without stealing ownership."""
from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from typing import Any

import pytest

from gamepilot.nav.input_reservation import claim, is_reserved, release
from gamepilot.sessions.mapped_actions import MappedActions

from .test_mapped_actions import profile
from .test_realtime_input import OTHER, OWNER, key, touch
from .test_realtime_input import session as session


class Navigation:
    def __init__(self, session: Any, *, device_id: str | None = None, failure: str | None = None):
        self.session = session
        self.device_id = device_id or session.device_id
        self.active = True
        self.failure = failure
        self.stops = 0
        claim(self.device_id, OTHER, role="camera", navigation=self)

    def stop(self) -> dict[str, Any]:
        self.stops += 1
        # Model a worker's final UP using another thread: takeover must not
        # hold either session lock while waiting for shutdown.
        def finish() -> None:
            with self.session.lock, self.session._input_lock:
                if self.failure == "release":
                    raise ConnectionError("UP failed")
            self.session.realtime_input(OTHER, {"type": "release"})
        with ThreadPoolExecutor(max_workers=1) as executor:
            executor.submit(finish).result(timeout=1)
        if self.failure != "active":
            self.active = False
        if self.failure not in ("active", "reserved"):
            release(self.device_id, OTHER)
        return {"active": self.active}


@pytest.mark.parametrize("event", [touch("down"), key("down"),
    {"type": "text", "text": "hello"},
    {"type": "scroll", "x": .2, "y": .3, "hscroll": 0, "vscroll": 1}])
def test_manual_intent_waits_for_navigation_release(session: Any, event: dict[str, Any]) -> None:
    run = Navigation(session)
    try:
        session.realtime_input(OTHER, touch("down"))
        assert run.stops == 0  # Navigation's own manual: owner never stops itself.
        session.realtime_input(OWNER, event)
        assert run.stops == 1 and not run.active
        assert not is_reserved(session.device_id, OTHER)
        events = session.controller.pointer_events
        assert events[1][0] == "up" and events[1][2] == OTHER
        if event["type"] == "touch":
            assert events[2][0] == "down" and events[2][2] == OWNER
        assert all(owner != OTHER for owner, _ in session._realtime_touches)
    finally:
        release(session.device_id, OTHER)


@pytest.mark.parametrize("failure", ["release", "active", "reserved"])
def test_unsafe_stop_refuses_manual_input_and_keeps_reservation(session: Any, failure: str) -> None:
    run = Navigation(session, failure=failure)
    try:
        session.realtime_input(OTHER, touch("down"))
        with pytest.raises(RuntimeError, match="手动输入已拒绝"):
            session.realtime_input(OWNER, touch("down"))
        assert run.stops == 1
        assert is_reserved(session.device_id, OTHER)
        assert not any(owner == OWNER for owner, _ in session._realtime_touches)
        assert not any(event[0] == "down" and event[2] == OWNER for event in session.controller.pointer_events)
    finally:
        release(session.device_id, OTHER)


def test_release_and_up_do_not_stop_new_navigation(session: Any) -> None:
    session.realtime_input(OWNER, touch("down"))
    session.realtime_input(OWNER, key("down"))
    run = Navigation(session)
    try:
        session.realtime_input(OWNER, touch("up"))
        session.realtime_input(OWNER, key("up"))
        session.realtime_input(OWNER, {"type": "release"})
        assert run.stops == 0 and run.active
    finally:
        release(session.device_id, OTHER)


def test_other_device_is_not_stopped(session: Any) -> None:
    run = Navigation(session, device_id="android:elsewhere")
    try:
        session.realtime_input(OWNER, touch("down"))
        assert run.stops == 0 and run.active
    finally:
        release(run.device_id, OTHER)


def test_reserved_mapped_owner_keeps_camera_sharing(session: Any) -> None:
    run = Navigation(session)
    claim(session.device_id, OWNER, role="mapped")
    try:
        session.realtime_input(OWNER, touch("down"))
        assert run.stops == 0 and run.active
    finally:
        release(session.device_id, OWNER)
        release(session.device_id, OTHER)


@pytest.mark.parametrize("mixed_camera", [False, True])
def test_manual_pointer_stops_mapped_hold_and_shared_camera(session: Any, mixed_camera: bool) -> None:
    actions = MappedActions(session)
    camera = None
    mapped_owner = "manual:00000000-0000-4000-8000-000000000003"
    try:
        actions.action(mapped_owner, profile(), "w", "down")
        if mixed_camera:
            camera = Navigation(session)
            session.realtime_input(OTHER, touch("down"))
        timer = actions._timer
        session.realtime_input(OWNER, touch("down"))
        assert not is_reserved(session.device_id, mapped_owner)
        assert mapped_owner not in actions._holds
        assert camera is None or camera.stops == 1
        events = session.controller.pointer_events
        manual_down = next(index for index, event in enumerate(events) if event[0] == "down" and event[2] == OWNER)
        assert any(event[0] == "up" and event[2] == mapped_owner for event in events[:manual_down])
        count = len(events)
        actions.heartbeat(mapped_owner)
        actions._tick(timer)
        assert len(events) == count
        with pytest.raises(ValueError, match="其他手动输入"):
            actions.action(mapped_owner, profile(), "w", "down")
    finally:
        actions.close()
        if camera is not None:
            release(session.device_id, OTHER)


def test_failed_mapped_up_refuses_manual_and_close_keeps_reservation(session: Any, monkeypatch: pytest.MonkeyPatch) -> None:
    actions = MappedActions(session)
    actions.action(OTHER, profile(), "w", "down")
    original = session.controller.touch_up
    def fail(**kwargs: Any) -> None:
        raise ConnectionError("UP uncertain")
    monkeypatch.setattr(session.controller, "touch_up", fail)
    try:
        with pytest.raises(RuntimeError, match="按键映射尚未安全释放"):
            session.realtime_input(OWNER, touch("down"))
        assert is_reserved(session.device_id, OTHER)
        assert actions._holds[OTHER].releasing and not actions._holds[OTHER].keys
        assert not any(event[0] == "down" and event[2] == OWNER for event in session.controller.pointer_events)
        count = len(session.controller.pointer_events)
        actions.heartbeat(OTHER)
        actions._tick(actions._timer)
        assert not any(event[0] == "down" for event in session.controller.pointer_events[count:])
        actions.close()
        assert is_reserved(session.device_id, OTHER)
        assert OTHER in actions._holds
    finally:
        monkeypatch.setattr(session.controller, "touch_up", original)
        actions.release(OTHER)
        actions.close()
    assert not is_reserved(session.device_id, OTHER)


def test_unknown_reservation_is_not_force_cleared_or_partially_stopped(session: Any) -> None:
    camera = Navigation(session)
    unknown = "manual:00000000-0000-4000-8000-000000000003"
    claim(session.device_id, unknown, role="mapped")
    try:
        with pytest.raises(ValueError, match="已有输入执行 owner"):
            session.realtime_input(OWNER, touch("down"))
        assert camera.stops == 0 and camera.active
        assert is_reserved(session.device_id, unknown)
        assert not session.controller.pointer_events
    finally:
        release(session.device_id, unknown)
        release(session.device_id, OTHER)


def test_session_stop_releases_mapped_claim_before_transport_close(session: Any) -> None:
    from gamepilot.nav.input_reservation import check

    session.mapping.action(OTHER, profile(), "w", "down")
    session.stop()
    assert not is_reserved(session.device_id, OTHER)
    assert not session._realtime_touches
    assert not session.mapping._holds
    assert session.controller.pointer_events[-1][0] == "up"
    # A later session reusing this device identity is not locked out by old claims.
    check(session.device_id, OWNER)
    with pytest.raises(RuntimeError, match="会话已关闭"):
        session.mapping.action(OTHER, profile(), "w", "down")
    count = len(session.controller.pointer_events)
    with pytest.raises(RuntimeError, match="会话已关闭"):
        session.realtime_input(OWNER, touch("down"))
    assert len(session.controller.pointer_events) == count


def test_session_stop_failed_up_retains_claim_until_confirmed_retry(session: Any, monkeypatch: pytest.MonkeyPatch) -> None:
    from gamepilot.nav.input_reservation import check

    session.mapping.action(OTHER, profile(), "w", "down")
    original = session.controller.touch_up
    def fail(**kwargs: Any) -> None:
        raise ConnectionError("UP uncertain")
    monkeypatch.setattr(session.controller, "touch_up", fail)
    session.stop()
    assert is_reserved(session.device_id, OTHER)
    assert session._realtime_touches
    assert session.mapping._holds[OTHER].releasing
    with pytest.raises(ValueError, match="已有输入执行 owner"):
        check(session.device_id, OWNER)
    count = len(session.controller.pointer_events)
    with pytest.raises(RuntimeError, match="会话已关闭"):
        session.mapping.action(OTHER, profile(), "w", "down")
    assert len(session.controller.pointer_events) == count
    # Only a confirmed owner-specific UP removes the old-device gate.
    monkeypatch.setattr(session.controller, "touch_up", original)
    session.mapping.release(OTHER)
    assert not is_reserved(session.device_id, OTHER)
    assert not session._realtime_touches
    check(session.device_id, OWNER)
