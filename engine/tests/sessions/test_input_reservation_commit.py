"""Revalidate reservations at realtime input commit, not only before takeover."""

from __future__ import annotations

from typing import Any

import pytest

from gamepilot.nav.input_reservation import claim, release

from .test_realtime_input import OTHER, OWNER, key, touch
from .test_realtime_input import session as session


@pytest.mark.parametrize(
    "event",
    [
        touch("down"),
        key("down"),
        {"type": "scroll", "x": 0.2, "y": 0.3, "hscroll": 0.0, "vscroll": 1.0},
        {"type": "text", "text": "queued input"},
    ],
    ids=["touch-down", "key-down", "scroll", "text"],
)
def test_reservation_claimed_after_precheck_rejects_commit(
    session: Any, monkeypatch: pytest.MonkeyPatch, event: dict[str, Any]
) -> None:
    takeovers: list[bool] = []

    def reserve_camera() -> None:
        # This hook runs after the early reservation check but before the input lock.
        claim(session.device_id, OTHER, role="camera")
        takeovers.append(True)

    monkeypatch.setattr(session._inputs, "_takeover_from_policy", reserve_camera)
    try:
        with pytest.raises(ValueError, match="输入执行 owner"):
            session.realtime_input(OWNER, event)
        assert takeovers == [True]
        assert session.controller.pointer_events == []
        assert session.controller.calls == []
        assert session._realtime_touches == {}
        assert session._realtime_keys == {}
        assert not session._manual_touch
    finally:
        release(session.device_id, OTHER)


def test_reserved_camera_blocks_move_but_allows_up(session: Any) -> None:
    session.realtime_input(OWNER, touch("down"))
    before = list(session.controller.pointer_events)
    claim(session.device_id, OTHER, role="camera")
    try:
        with pytest.raises(ValueError, match="输入执行 owner"):
            session.realtime_input(OWNER, touch("move"))
        assert session.controller.pointer_events == before
        assert session._realtime_touches == {(OWNER, 0): 1}
        session.realtime_input(OWNER, touch("up"))
        assert not session.controller.active_touches
        assert not session._manual_touch
    finally:
        release(session.device_id, OTHER)
