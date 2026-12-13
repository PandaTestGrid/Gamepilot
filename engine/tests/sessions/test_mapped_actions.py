"""Mapped input parity and fail-closed lifecycle using fake sessions only."""
import math
import threading
import time
import uuid
from types import SimpleNamespace

import pytest

from gamepilot.nav.input_reservation import claim, release
from gamepilot.sessions.mapped_actions import MappedActions


def profile(**patch):
    return {"id": "game", "joystick": {"centerX": .2, "centerY": .7, "radius": .1},
            "camera": {"centerX": .7, "centerY": .5, "sensitivity": 100},
            "buttons": [{"key": "space", "x": .9, "y": .8}], **patch}


class Session:
    def __init__(self):
        self.device_id = str(uuid.uuid4())
        self.controller = SimpleNamespace(channel="scrcpy")
        self._stop = threading.Event()
        self._input_lock = threading.Lock()
        self._realtime_touches, self._realtime_keys = {}, {}
        self._legacy_manual_touch = self._manual_touch = self.running = False
        self.events = []

    def realtime_input(self, owner, event):
        self.events.append((owner, event.copy()))


def owner():
    return "manual:" + str(uuid.uuid4())


def test_movement_normalized_radius_buttons_and_camera_slots():
    session = Session()
    executor = MappedActions(session)
    identity = owner()
    try:
        executor.action(identity, profile(), "w", "down")
        executor.action(identity, profile(), "d", "down")
        event = session.events[-1][1]
        assert event["pointerId"] == 0
        assert event["x"] == pytest.approx(.2 + .1 / math.sqrt(2))
        assert event["y"] == pytest.approx(.7 - .1 / math.sqrt(2))
        executor.action(identity, profile(), "space", "down")
        assert session.events[-1][1]["pointerId"] == 1
        executor.action(identity, profile(), "arrowright", "down")
        time.sleep(.095)
        moves = [event for _, event in session.events if event.get("pointerId") == 9 and event["phase"] == "move"]
        assert moves and moves[0]["x"] == pytest.approx(.71)
        executor.action(identity, profile(), "arrowright", "up")
        assert session.events[-1][1]["phase"] == "up"
        executor.action(identity, profile(), "space", "up")
        assert any(e.get("pointerId") == 1 and e.get("phase") == "up" for _, e in session.events)
    finally:
        executor.close()


def test_release_cancels_stale_tick_and_is_owner_scoped():
    session = Session()
    executor = MappedActions(session)
    first, other = owner(), owner()
    try:
        executor.action(first, profile(), "arrowright", "down")
        timer = executor._timer
        executor.release(other)
        executor.release(first)
        count = len(session.events)
        executor._tick(timer)
        time.sleep(.05)
        assert len(session.events) == count
        executor.action(first, profile(), "arrowright", "up")
        assert len(session.events) == count
    finally:
        executor.close()


def test_lease_heartbeat_and_reservation_conflicts():
    session = Session()
    clock = [1.]
    executor = MappedActions(session, clock=lambda: clock[0])
    identity, competitor = owner(), owner()
    try:
        executor.action(identity, profile(), "w", "down")
        with pytest.raises(ValueError):
            claim(session.device_id, competitor)
        clock[0] = 1.5
        executor.heartbeat(identity)
        clock[0] = 2.1
        executor._tick(executor._timer)
        assert identity in executor._holds
        clock[0] = 2.31
        executor._tick(executor._timer)
        assert identity not in executor._holds
        claim(session.device_id, competitor)
        with pytest.raises(ValueError):
            executor.action(identity, profile(), "w", "down")
    finally:
        executor.close()
        release(session.device_id, competitor)


def test_camera_edge_reset_and_sensitivity():
    session = Session()
    executor = MappedActions(session)
    identity = owner()
    config = profile(camera={"centerX": .94, "centerY": .5, "sensitivity": 200})
    try:
        executor.action(identity, config, "arrowright", "down")
        executor._tick(executor._timer)
        assert [e["phase"] for _, e in session.events] == ["down", "up", "down"]
        assert session.events[-1][1]["x"] == .94
    finally:
        executor.close()


def test_failed_release_never_resurrects_camera_and_retries():
    session = Session()
    executor = MappedActions(session)
    identity = owner()
    original = session.realtime_input
    failed = [True]

    def send(owner, event):
        if event["type"] == "release" and failed[0]:
            raise RuntimeError("failed UP")
        original(owner, event)

    session.realtime_input = send
    try:
        executor.action(identity, profile(), "arrowright", "down")
        with pytest.raises(RuntimeError):
            executor.release(identity)
        count = len(session.events)
        executor._tick(executor._timer)
        assert len(session.events) == count
        assert executor._holds[identity].releasing
        failed[0] = False
        executor.release(identity)
        assert identity not in executor._holds
    finally:
        executor.close()


def test_invalid_and_disabled_mapping_never_creates_touch():
    session = Session()
    executor = MappedActions(session)
    config = profile(joystick={"enabled": False, "centerX": .2, "centerY": .7, "radius": .1})
    try:
        with pytest.raises(ValueError):
            executor.action(owner(), config, "w", "down")
        assert not any(e.get("phase") == "down" for _, e in session.events)
        with pytest.raises(ValueError):
            executor.action(owner(), profile(camera={"centerX": float("nan"), "centerY": .5}), "w", "down")
    finally:
        executor.close()
