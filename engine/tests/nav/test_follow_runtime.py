"""Safety tests use fake sessions only; never connect to or operate a game."""
import threading
import time
from types import SimpleNamespace

import numpy as np
import pytest

from gamepilot.nav.follow_runtime import FollowManager


class Session:
    def __init__(self):
        self.controller = SimpleNamespace(channel="scrcpy")
        self._stop = threading.Event()
        self._input_lock = threading.Lock()
        self._realtime_touches = {}
        self._realtime_keys = {}
        self._legacy_manual_touch = self._manual_touch = self.running = False
        self.events = []
        self.fail_move = False
        self.image = np.zeros((200, 400, 3), np.uint8)
        self.push(1)

    def push(self, index):
        self._latest_frame = SimpleNamespace(index=index, image=self.image, ts=time.time())

    def realtime_input(self, owner, event):
        self.events.append((owner, event.copy()))
        if event["type"] == "release":
            self._realtime_touches.pop((owner, 0), None)
        elif event["phase"] == "down":
            self._realtime_touches[(owner, 0)] = 1
        elif event["phase"] == "up":
            self._realtime_touches.pop((owner, 0), None)
        elif self.fail_move:
            raise RuntimeError("injected move failure")
        self._manual_touch = bool(self._realtime_touches)


def params(**patch):
    return {"route": [[10, 10], [100, 10]], "tracking": {"roi": [0, 0, 1, 1]},
            "joystick": {"center": [.5, .5], "radius": .1},
            "follow": {"steeringMode": "north-up"}, "calibrated": True, **patch}


def pose(x=10, y=10):
    return SimpleNamespace(x=x, y=y, score=.9)


def wait_for(predicate, timeout=2):
    deadline = time.monotonic() + timeout
    while not predicate():
        if time.monotonic() > deadline:
            pytest.fail("runtime condition timed out")
        time.sleep(.005)


def begin(session=None, tracker=None, **options):
    session = session or Session()
    manager = FollowManager(tracker=tracker or (lambda *args: pose()))
    status = manager.start(session, "device", session.image, params(**options))
    return session, manager, manager.get(status["runId"])


@pytest.mark.parametrize("patch", [
    {"route": []}, {"route": [[400, 0]]}, {"route": [[0, -1]]},
    {"route": [[float("nan"), 0]]}, {"route": [[True, 0]]}, {"route": [[0, 0]] * 20001},
    {"calibrated": False}, {"joystick": {"center": [0, 0], "radius": .1}},
    {"follow": {"steeringMode": "camera-relative"}},
])
def test_invalid_request_never_inputs(patch):
    session = Session()
    manager = FollowManager(tracker=lambda *args: pose())
    with pytest.raises(ValueError):
        manager.start(session, "device", session.image, params(**patch))
    assert not session.events


@pytest.mark.parametrize("reason", ["far", "lost", "running", "manual", "closed", "channel", "old"])
def test_preflight_failure_never_inputs(reason):
    session = Session()
    def tracker(*args):
        if reason == "far":
            return pose(300, 100)
        return None if reason == "lost" else pose()
    if reason == "running":
        session.running = True
    elif reason == "manual":
        session._manual_touch = True
    elif reason == "closed":
        session._stop.set()
    elif reason == "channel":
        session.controller.channel = "adb"
    elif reason == "old":
        session._latest_frame.ts -= 1
    with pytest.raises(ValueError):
        FollowManager(tracker=tracker).start(session, "d", session.image, params())
    assert not session.events


def test_waits_for_new_frame_and_arrives_without_touch():
    session, manager, run = begin(route=[[10, 10]])
    time.sleep(.04)
    assert not session.events
    session.push(2)
    wait_for(lambda: not run.active)
    assert run.snapshot()["state"] == "arrived"
    assert all(event["type"] == "release" for _, event in session.events)
    manager.shutdown()


def test_pulse_stop_releases_and_corrects_aspect_ratio():
    session, manager, run = begin()
    session.push(2)
    wait_for(lambda: any(e.get("phase") == "move" for _, e in session.events))
    result = run.stop()
    assert not result["active"] and result["state"] == "stopped"
    assert not session._realtime_touches
    move = next(e for _, e in session.events if e.get("phase") == "move")
    assert move["x"] == pytest.approx(.55)
    assert move["y"] == pytest.approx(.5)
    assert session.events[-1][1] == {"type": "release"}
    assert session.events[0][0].startswith("manual:")
    manager.shutdown()


def test_pause_releases_before_ack_and_resume_needs_new_frame():
    session, manager, run = begin()
    session.push(2)
    wait_for(lambda: bool(session._realtime_touches))
    assert run.set_paused(True)["state"] == "paused"
    assert not session._realtime_touches
    count = len(session.events)
    time.sleep(.04)
    assert len(session.events) == count
    run.set_paused(False)
    time.sleep(.04)
    assert len(session.events) == count
    run.stop()
    manager.shutdown()


@pytest.mark.parametrize("failure", ["lost", "exception", "stale", "foreign", "disconnect"])
def test_failure_releases(failure):
    session = Session()
    calls = 0
    def tracker(*args):
        nonlocal calls
        calls += 1
        return None if failure == "lost" and calls > 1 else pose()
    session, manager, run = begin(session, tracker)
    if failure == "exception":
        session.fail_move = True
    if failure == "foreign":
        session._realtime_keys[("manual:other", 1)] = 0
    if failure == "disconnect":
        session._stop.set()
    if failure != "stale":
        session.push(2)
    wait_for(lambda: not run.active)
    assert not session._realtime_touches
    assert session.events[-1][1] == {"type": "release"}
    assert run.snapshot()["state"] == {"lost": "lost", "stale": "stale"}.get(failure, "error")
    manager.shutdown()


def test_double_start_and_terminal_restart():
    session, manager, run = begin()
    with pytest.raises(ValueError, match="已有"):
        manager.start(session, "device", session.image, params())
    run.stop()
    session.push(3)
    status = manager.start(session, "device", session.image, params())
    assert status["runId"] != run.run_id
    manager.shutdown()


def test_camera_facing_roi_is_cropped_and_lost_never_drives():
    session = Session()
    seen = []
    def detector(image, config):
        seen.append(image.shape)
        return None
    manager = FollowManager(tracker=lambda *args: pose(), detector=detector)
    result = manager.start(session, "d", session.image, params(
        follow={"steeringMode": "camera-relative"}, facing={"roi": [.1, .1, .5, .5]}))
    run = manager.get(result["runId"])
    session.push(2)
    wait_for(lambda: not run.active)
    assert seen == [(100, 200, 3)]
    assert run.snapshot()["state"] == "lost"
    assert all(e["type"] == "release" for _, e in session.events)
    manager.shutdown()


def test_client_lease_expires_and_releases():
    session, manager, run = begin()
    run._last_poll -= 3
    session.push(2)
    wait_for(lambda: not run.active)
    assert run.snapshot()["state"] == "stopped"
    assert "心跳" in run.snapshot()["error"]
    assert not session._realtime_touches
    manager.shutdown()


@pytest.mark.parametrize("field,value", [("ts", True), ("ts", float("inf")), ("ts", time.time() + 100), ("index", -1)])
def test_invalid_frame_metadata_no_input(field, value):
    session = Session()
    setattr(session._latest_frame, field, value)
    with pytest.raises(ValueError):
        FollowManager(tracker=lambda *args: pose()).start(session, "d", session.image, params())
    assert not session.events


def test_stop_retries_failed_terminal_release():
    session, manager, run = begin()
    original = session.realtime_input
    broken = True
    def input_with_failed_release(owner, event):
        if broken and event["type"] == "release":
            raise RuntimeError("release failed")
        original(owner, event)
    session.realtime_input = input_with_failed_release
    session.push(2)
    wait_for(lambda: run.snapshot()["releasePending"])
    assert run.snapshot()["state"] == "error"
    assert run.active  # UI retains its stop handle; device remains reserved.
    with pytest.raises(ValueError, match="已有"):
        manager.start(session, "device", session.image, params())
    with pytest.raises(ValueError, match="释放"):
        run.set_paused(False)
    with pytest.raises(RuntimeError, match="release failed"):
        run.stop()
    assert run.active and run.snapshot()["releasePending"]
    broken = False
    stopped = run.stop()
    assert not stopped["active"] and not stopped["releasePending"]
    assert not session._realtime_touches
    manager.shutdown()


def test_tracking_must_not_drive_an_expired_frame():
    session = Session()
    count = 0
    def tracker(*args):
        nonlocal count
        count += 1
        if count > 1:
            session._latest_frame.ts -= 1
        return pose()
    session, manager, run = begin(session, tracker)
    session.push(2)
    wait_for(lambda: not run.active)
    assert run.snapshot()["state"] == "stale"
    assert all(e["type"] == "release" for _, e in session.events)
    manager.shutdown()


def test_localization_jump_stops_without_touch():
    session = Session()
    count = 0
    def tracker(*args):
        nonlocal count
        count += 1
        return pose() if count == 1 else pose(300, 100)
    session, manager, run = begin(session, tracker)
    session.push(2)
    wait_for(lambda: not run.active)
    assert run.snapshot()["state"] == "lost"
    assert all(e["type"] == "release" for _, e in session.events)
    manager.shutdown()
