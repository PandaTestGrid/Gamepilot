"""Policy navigation authority uses the normal tracked transport, never public bypasses."""
import threading
from typing import Any

import pytest

from gamepilot.core.bezier_trajectory import ActionDeferredError
from gamepilot.nav.input_reservation import claim, is_reserved, release
from gamepilot.sessions.policy_navigation_input import _PolicyNavigationInput

from .test_realtime_input import OWNER, touch
from .test_realtime_input import session as session


def test_delegate_does_not_take_over_or_pause_policy(session: Any, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(session._inputs, "_takeover_from_policy", lambda: pytest.fail("self takeover"))
    token = _PolicyNavigationInput(session, OWNER, object(), lambda: True, threading.Event())
    claim(session.device_id, OWNER)
    try:
        token.send(touch("down"))
        assert session._realtime_touches == {(OWNER, 0): 1}
        assert not session._manual_touch
        with pytest.raises(ValueError, match="公共输入"):
            session.realtime_input(OWNER, touch("move"))
        token.close()
        assert not session._realtime_touches
    finally:
        release(session.device_id, OWNER)


@pytest.mark.parametrize("invalidate", ["cancel", "generation"])
def test_stale_authority_refuses_move_but_releases(session: Any, invalidate: str) -> None:
    cancel = threading.Event()
    state = [True]
    token = _PolicyNavigationInput(session, OWNER, object(), lambda: state[0], cancel)
    token.send(touch("down"))
    if invalidate == "cancel":
        cancel.set()
    else:
        state[0] = False
    with pytest.raises(RuntimeError, match="过期"):
        token.send(touch("move"))
    token.close()
    assert not session._realtime_touches
    assert session.controller.pointer_events[-1][0] == "up"


def test_failed_up_retains_holds_and_blocks_next_action(session: Any, monkeypatch: pytest.MonkeyPatch) -> None:
    token = _PolicyNavigationInput(session, OWNER, object(), lambda: True, threading.Event())
    claim(session.device_id, OWNER)
    original = session.controller.touch_up
    try:
        token.send(touch("down"))
        def fail(**kwargs: Any) -> None:
            raise ConnectionError("UP uncertain")
        monkeypatch.setattr(session.controller, "touch_up", fail)
        with pytest.raises(ConnectionError):
            token.close()
        assert session._manual_touch and session._realtime_touches
        assert is_reserved(session.device_id, OWNER)
        with pytest.raises(ActionDeferredError), session._automatic_input():
            pytest.fail("next policy action acquired input")
        with pytest.raises(RuntimeError, match="尚未释放"):
            _PolicyNavigationInput(session, OWNER, object(), lambda: True, threading.Event())
        monkeypatch.setattr(session.controller, "touch_up", original)
        token.close()
        assert not session._manual_touch
    finally:
        release(session.device_id, OWNER)


def test_unconfirmed_child_stop_blocks_gate_even_without_holds(session: Any) -> None:
    token = _PolicyNavigationInput(session, OWNER, object(), lambda: True, threading.Event())
    token.close(retain=True)
    assert not session._realtime_touches
    assert session._manual_touch
    with pytest.raises(ActionDeferredError), session._automatic_input():
        pytest.fail("unconfirmed child allowed next action")
    with pytest.raises(RuntimeError, match="尚未释放"):
        _PolicyNavigationInput(session, OWNER, object(), lambda: True, threading.Event())
    token.close()
    assert not session._manual_touch
