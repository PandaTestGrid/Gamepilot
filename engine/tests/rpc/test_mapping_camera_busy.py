"""Camera reservation soft rejection uses real mapped actions and session input."""
from types import SimpleNamespace
from unittest.mock import Mock

import pytest

from gamepilot.nav.input_reservation import _RESERVATIONS, CameraReservationBusyError, claim, release
from gamepilot.rpc.mapping import register
from gamepilot.sessions.mapped_actions import CameraMappingBusyError

from ..sessions.test_mapped_actions import profile
from ..sessions.test_realtime_input import OTHER, OWNER

pytest_plugins = ["tests.sessions.test_realtime_input"]


def action_handler(session):
    registered = {}

    def method(name):
        def add(handler):
            registered[name] = handler
            return handler
        return add

    register(SimpleNamespace(method=method), SimpleNamespace(get=lambda _: session))
    return registered["mapping.action"]


def params(key, phase="down", **patch):
    return {"deviceId": "android:fake", "owner": OWNER, "profile": profile(),
            "key": key, "phase": phase, **patch}


@pytest.mark.parametrize("camera_contact", [False, True])
def test_camera_busy_preserves_movement_buttons_and_reservations(session, monkeypatch, camera_contact):
    # No background timer races: production action/InputService still execute.
    monkeypatch.setattr(session.mapping, "_schedule", lambda: None)
    action = action_handler(session)
    claim(session.device_id, OTHER, role="camera")
    try:
        if camera_contact:
            session.realtime_input(OTHER, {"type": "touch", "phase": "down", "pointerId": 9, "x": .7, "y": .5})
        assert action(params("w")) == {"ok": True}
        assert action(params("space")) == {"ok": True}
        hold = session.mapping._holds[OWNER]
        keys, contacts, buttons = hold.keys.copy(), hold.contacts.copy(), hold.buttons.copy()
        deadline = hold.deadline
        touches = session._realtime_touches.copy()
        reservations = _RESERVATIONS[session.device_id].copy()
        send_input = Mock(wraps=session.realtime_input)
        monkeypatch.setattr(session, "realtime_input", send_input)

        assert action(params("arrowright")) == {
            "ok": True, "accepted": False, "reason": "camera_busy",
            "message": "镜头正由目标监控自动校正，停止监控后可手动控制",
        }
        send_input.assert_not_called()
        assert session.mapping._holds[OWNER] is hold
        assert (hold.keys, hold.contacts, hold.buttons, hold.deadline) == (keys, contacts, buttons, deadline)
        assert session._realtime_touches == touches
        assert _RESERVATIONS[session.device_id] == reservations
        assert action(params("arrowright", "up")) == {"ok": True}
        assert session._realtime_touches == touches
        assert action(params("d")) == {"ok": True}
        session.realtime_input(OTHER, {"type": "release"})
        release(session.device_id, OTHER)
        assert action(params("arrowright")) == {"ok": True}
    finally:
        session.mapping.release(OWNER)
        session.realtime_input(OTHER, {"type": "release"})
        release(session.device_id, OTHER)


@pytest.mark.parametrize("key", ["arrowright", "w", "space"])
def test_exclusive_navigation_remains_rpc_error(session, monkeypatch, key):
    monkeypatch.setattr(session.mapping, "_schedule", lambda: None)
    action = action_handler(session)
    claim(session.device_id, OTHER)
    try:
        with pytest.raises(ValueError) as error:
            action(params(key))
        assert not isinstance(error.value, CameraMappingBusyError)
        assert session.mapping._holds == {}
        assert _RESERVATIONS[session.device_id] == {OTHER: "exclusive"}
    finally:
        release(session.device_id, OTHER)


def test_only_mapping_specific_busy_is_softened(session, monkeypatch):
    action = action_handler(session)
    for error in (ValueError("镜头正由目标监控自动校正，停止监控后可手动控制"), CameraReservationBusyError("busy")):
        monkeypatch.setattr(session.mapping, "action", Mock(side_effect=error))
        with pytest.raises(type(error)):
            action(params("arrowright"))


def test_reservation_busy_is_atomic_and_still_value_error(session):
    claim(session.device_id, OTHER, role="camera")
    try:
        with pytest.raises(CameraReservationBusyError):
            claim(session.device_id, OWNER)
        assert _RESERVATIONS[session.device_id] == {OTHER: "camera"}
    finally:
        release(session.device_id, OTHER)
