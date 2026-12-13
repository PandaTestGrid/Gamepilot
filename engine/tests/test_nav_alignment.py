"""Bounded alignment lifecycle and RPC contract without device hardware."""
import threading
import time
from types import SimpleNamespace

import numpy as np
import pytest

from gamepilot.nav import input_reservation
from gamepilot.nav.alignment_runtime import AlignmentManager, AlignmentRun, parse_request
from gamepilot.nav.localize import Pose
from gamepilot.rpc import nav_alignment


def params(**updates):
    return {"deviceId": "d", "mapId": "a" * 32, "target": [80, 20],
            "joystick": {"center": [.2, .7], "radius": .08},
            "camera": {"roi": [.6, .2, .3, .5]}, **updates}


def session():
    item = SimpleNamespace(controller=SimpleNamespace(channel="scrcpy"), _stop=threading.Event(),
                           running=False, _input_lock=threading.RLock(), _realtime_touches={},
                           _realtime_keys={}, _legacy_manual_touch=False, _manual_touch=False)
    item._latest_frame = SimpleNamespace(image=np.zeros((100, 100, 3), np.uint8), index=1, ts=time.time())
    item.events = []
    item.realtime_input = lambda owner, event: item.events.append((owner, event))
    return item


def make_run(item=None, **options):
    item = item or session()
    image = np.zeros((100, 100, 3), np.uint8)
    profile = {"roi": [0, 0, .5, .5], "targets": [{"id": "arrow", "samples": [{}]}], "activeTargetId": "arrow"}
    run = AlignmentRun(item, "d", "a" * 32, image, [0, 0, .5, .5], profile,
                       parse_request(params(), image), tracker=lambda *_: Pose(20, 80, .9),
                       observer=lambda *_: {"status": "matched", "selected": {"angle": 45}}, **options)
    return run


def test_request_strict_and_bounded():
    image = np.zeros((100, 100, 3), np.uint8)
    for update in ({"target": [100, 0]}, {"target": [True, 0]}, {"maxSeconds": 11},
                   {"camera": None}, {"dirty": True}, {"joystick": {"center": [0, 0], "radius": float("nan")}}):
        with pytest.raises(ValueError):
            parse_request(params(**update), image)


def test_forward_then_fresh_heading_aligned_and_releases(monkeypatch):
    run = make_run()
    seen = []

    def fresh(previous):
        assert run.session.events[-1][1]["type"] == "release"
        frame = run.session._latest_frame
        frame.index = previous + 1
        frame.ts = time.time()
        seen.append(frame.index)
        return frame

    monkeypatch.setattr(run, "_fresh", fresh)
    run.start()
    run._thread.join(1)
    assert run.snapshot()["state"] == "aligned"
    assert run.snapshot()["heading"] == 45
    assert run.snapshot()["pulseCount"] == 1
    assert seen
    assert [event["phase"] for _, event in run.session.events if event["type"] == "touch"] == ["down", "move"]
    assert run.session.events[-1][1]["type"] == "release"
    assert "d" not in input_reservation._OWNERS


def test_correction_precedes_next_forward(monkeypatch):
    run = make_run()
    headings = iter((0, 45))
    run.observer = lambda *_: {"status": "matched", "selected": {"angle": next(headings)}}

    def fresh(previous):
        frame = run.session._latest_frame
        frame.index, frame.ts = previous + 1, time.time()
        return frame

    monkeypatch.setattr(run, "_fresh", fresh)
    run.start()
    run._thread.join(1)
    assert run.snapshot()["state"] == "aligned"
    pointers = [event["pointerId"] for _, event in run.session.events if event.get("phase") == "down"]
    assert pointers == [0, 1, 0]
    assert not run.active


def test_heartbeat_watchdog_releases_while_observation_stalls(monkeypatch):
    run = make_run()
    entered, unblock = threading.Event(), threading.Event()

    def observe(frame, **kwargs):
        if kwargs.get("heading", True):
            entered.set()
            unblock.wait(2)
        else:
            run._pose = {"x": 20, "y": 80, "score": .9}

    monkeypatch.setattr(run, "_observe", observe)
    monkeypatch.setattr(run, "_fresh", lambda _: run.session._latest_frame)
    run.start()
    assert entered.wait(1)
    run._last_poll -= 1
    run._watchdog.join(1)
    assert run._stop.is_set()
    assert run.session.events[-1][1]["type"] == "release"
    unblock.set()
    run._thread.join(1)
    assert not run.active
    assert "d" not in input_reservation._OWNERS


def test_stop_and_reservation_conflict():
    run = make_run()
    input_reservation.claim("d", "other")
    try:
        with pytest.raises(ValueError, match="导航执行"):
            run.start()
        assert not run.session.events
    finally:
        input_reservation.release("d", "other")
    run.start()
    result = run.stop()
    assert not result["active"]
    assert "d" not in input_reservation._OWNERS


def test_release_failure_retains_ownership_until_stop_retry():
    run = make_run()
    input_reservation.claim("d", run.owner)
    run.session.realtime_input = lambda *_: (_ for _ in ()).throw(RuntimeError("UP failed"))
    run._finish()
    assert run.active and run.snapshot()["releasePending"]
    assert input_reservation._OWNERS["d"] == run.owner
    run.session.realtime_input = lambda *_: None
    assert not run.stop()["active"]
    assert "d" not in input_reservation._OWNERS


def test_stale_or_missing_localization_never_sends_input():
    run = make_run()
    run.session._latest_frame.ts -= 2
    with pytest.raises(ValueError, match="过期"):
        run.start()
    assert not run.session.events
    run.session._latest_frame.ts = time.time()
    run.tracker = lambda *_: None
    with pytest.raises(ValueError, match="定位丢失"):
        run.start()
    assert not run.session.events


def test_pulse_cap_and_deadline_are_hard_limits():
    run = make_run()
    run._size = (100, 100)
    run._pulses = 24
    with pytest.raises(TimeoutError, match="次数"):
        run._pulse(run.session._latest_frame)
    assert not run.session.events
    run._start -= 11
    with pytest.raises(TimeoutError, match="时间"):
        run._pulse(run.session._latest_frame)
    assert not run.session.events


def test_ambiguous_heading_stops_and_releases(monkeypatch):
    run = make_run()
    run.observer = lambda *_: {"status": "ambiguous", "selected": {"angle": 45}}

    def fresh(previous):
        run.session._latest_frame.index = previous + 1
        run.session._latest_frame.ts = time.time()
        return run.session._latest_frame

    monkeypatch.setattr(run, "_fresh", fresh)
    run.start()
    run._thread.join(1)
    assert run.snapshot()["state"] == "error"
    assert "朝向感知" in run.snapshot()["error"]
    assert run.snapshot()["pulseCount"] == 1
    assert not run.active
    assert "d" not in input_reservation._OWNERS


def test_rpc_saved_configuration_and_status_heartbeat(monkeypatch):
    methods = {}
    server = SimpleNamespace(method=lambda name: lambda handler: methods.setdefault(name, handler))
    item = session()
    monkeypatch.setattr(nav_alignment.store, "load_map", lambda _: (SimpleNamespace(minimap_roi=[0, 0, .5, .5]), item._latest_frame.image))
    monkeypatch.setattr(nav_alignment.perception_store, "load_profile", lambda _: {"saved": True})
    runtime = nav_alignment.register(server, SimpleNamespace(get=lambda _: item))
    calls = []
    monkeypatch.setattr(runtime, "start", lambda *args: calls.append(args) or {"runId": "r"})
    assert methods["nav.alignment.start"](params()) == {"runId": "r"}
    assert calls[0][5] == {"saved": True}
    run = SimpleNamespace(heartbeat=lambda: calls.append("heartbeat"), snapshot=lambda: {"active": True}, stop=lambda: {"active": False})
    monkeypatch.setattr(runtime, "get", lambda _: run)
    assert methods["nav.alignment.status"]({"runId": "r"})["active"]
    assert calls[-1] == "heartbeat"
    assert not methods["nav.alignment.stop"]({"runId": "r"})["active"]
    assert isinstance(runtime, AlignmentManager)
