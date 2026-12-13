"""A failed realtime runtime must not release concurrent movement ownership."""

from __future__ import annotations

from typing import Any

import pytest

from . import test_realtime_input as realtime_fixtures
from .test_realtime_input import OTHER, OWNER, key, touch

session = realtime_fixtures.session


def test_failed_down_compensates_only_initiating_owner(session: Any, monkeypatch: pytest.MonkeyPatch) -> None:
    session.realtime_input(OWNER, touch("down"))
    session.realtime_input(OWNER, key("down"))
    controller = session.controller
    original_down = controller.touch_down

    def down(x: float, y: float, *, pointer_id: int, owner: str) -> None:
        original_down(x, y, pointer_id=pointer_id, owner=owner)
        if owner == OTHER:
            # A failed write may already have reached the device.
            raise ConnectionError("uncertain camera DOWN write")

    monkeypatch.setattr(controller, "touch_down", down)
    with pytest.raises(ConnectionError, match="camera DOWN"):
        session.realtime_input(OTHER, touch("down"))

    assert session._realtime_touches == {(OWNER, 0): 1}
    assert session._realtime_keys == {(OWNER, 29): 0}
    assert controller.active_touches == {1: (OWNER, 0.2, 0.3)}
    assert [(event[0], event[2]) for event in controller.pointer_events] == [
        ("down", OWNER),
        ("down", OTHER),
        ("up", OTHER),
    ]
    assert controller.calls == [("key", "down", 29, 0, 0)]
    assert session._manual_touch
    session.realtime_input(OWNER, touch("up"))
    session.realtime_input(OWNER, key("up"))
    assert not controller.active_touches
    assert not session._manual_touch


def test_failed_owner_release_retry_preserves_other_contacts(session: Any, monkeypatch: pytest.MonkeyPatch) -> None:
    session.realtime_input(OWNER, touch("down"))
    session.realtime_input(OTHER, touch("down"))
    controller = session.controller
    original_up = controller.touch_up
    attempts: list[tuple[int, str]] = []
    failing = True

    def up(*, pointer_id: int, owner: str) -> None:
        attempts.append((pointer_id, owner))
        if owner == OTHER and failing:
            raise ConnectionError("temporary camera UP failure")
        original_up(pointer_id=pointer_id, owner=owner)

    monkeypatch.setattr(controller, "touch_up", up)
    with pytest.raises(ConnectionError, match="camera UP"):
        session.realtime_input(OTHER, {"type": "release"})
    assert attempts == [(2, OTHER), (2, OTHER)]
    assert session._realtime_touches == {(OWNER, 0): 1, (OTHER, 0): 2}
    assert controller.active_touches == {1: (OWNER, 0.2, 0.3), 2: (OTHER, 0.2, 0.3)}
    assert session._manual_touch

    failing = False
    session.realtime_input(OTHER, {"type": "release"})
    assert attempts == [(2, OTHER)] * 3
    assert session._realtime_touches == {(OWNER, 0): 1}
    assert controller.active_touches == {1: (OWNER, 0.2, 0.3)}
    assert session._manual_touch
    session.realtime_input(OWNER, touch("up"))
    assert not session._manual_touch


@pytest.mark.parametrize("initiator_holds", [False, True])
def test_capability_failure_cleans_only_initiating_owner(session: Any, initiator_holds: bool) -> None:
    session.realtime_input(OWNER, touch("down"))
    session.realtime_input(OWNER, key("down"))
    if initiator_holds:
        session.realtime_input(OTHER, touch("down"))
        session.realtime_input(OTHER, key("down", 30))
    session.controller.channel = "adb"
    with pytest.raises(RuntimeError, match="fallback"):
        session.realtime_input(OTHER, {"type": "release"})
    assert session._realtime_touches == {(OWNER, 0): 1}
    assert session._realtime_keys == {(OWNER, 29): 0}
    assert session.controller.active_touches == {1: (OWNER, 0.2, 0.3)}
    assert not any(call[:3] == ("key", "up", 29) for call in session.controller.calls)
    assert session._manual_touch
    session.controller.channel = "scrcpy"
    session.realtime_input(OWNER, touch("up"))
    session.realtime_input(OWNER, key("up"))
    assert not session._manual_touch
