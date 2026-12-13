"""Fake input only; never connects to a device."""
import threading
from types import SimpleNamespace

import pytest

from gamepilot.nav.target_runtime import TargetManager, TargetRun, parse_request

from .test_follow_runtime import Session, wait_for


def params(**patch):
    return {"targetRoi": [.2, .2, .1, .1], "joystick": {"center": [.2, .7], "radius": .08},
            "calibrated": True, **patch}


class Tracker:
    def __init__(self, *args, **kwargs):
        pass

    def match(self, image):
        return {"found": True, "x": .5, "y": .3, "bbox": [.45, .25, .1, .1], "reason": None}


@pytest.mark.parametrize('patch', [
    {'calibrated': False}, {'maxSeconds': 3601}, {'maxSeconds': True}, {'maxSeconds': float('nan')},
    {'targetRoi': [0, 0, 2, 1]}, {'targetRoi': [0, 0, 0, 1]}, {'minScore': .1},
    {'deadzone': float('inf')}, {'bogus': 1}, {'avoidance': {'backend': 'unknown'}},
    {'joystick': {'center': [0, 0], 'radius': .1}},
])
def test_invalid_config(patch):
    with pytest.raises(ValueError):
        parse_request(params(**patch))


def begin(**options):
    session = Session()
    run = TargetRun(session, 'd', parse_request(params()), tracker_factory=Tracker, **options)
    run.start()
    return session, run


def test_continuous_one_owner_and_stop_releases():
    session, run = begin()
    try:
        wait_for(lambda: any(e.get('phase') == 'move' for _, e in session.events))
        session.push(2)
        wait_for(lambda: sum(e.get('phase') == 'move' for _, e in session.events) == 2)
        assert sum(e.get('phase') == 'down' for _, e in session.events) == 1
        assert len({owner for owner, _ in session.events}) == 1
    finally:
        result = run.stop()
    assert not result['active']
    assert result['state'] == 'stopped'
    assert session.events[-1][1] == {'type': 'release'}


def test_lost_target_never_moves():
    class Lost(Tracker):
        def match(self, image):
            return {'found': False, 'reason': 'ambiguous'}
    session = Session()
    run = TargetRun(session, 'd', parse_request(params()), tracker_factory=Lost)
    run.start()
    wait_for(lambda: not run.active)
    assert run.snapshot()['state'] == 'lost'
    assert '多个相似标记' in run.snapshot()['error']
    assert run.snapshot()['observation']['reason'] == 'ambiguous'
    assert all(e['type'] == 'release' for _, e in session.events)


def test_heartbeat_expiry_releases():
    session, run = begin()
    wait_for(lambda: run._held)
    wait_for(lambda: not run.active)
    assert run.snapshot()['state'] == 'stopped'
    assert session.events[-1][1]['type'] == 'release'


def test_timeout_and_session_conflict():
    session = Session()
    session._realtime_touches[('other', 0)] = 1
    with pytest.raises(ValueError, match='owner'):
        TargetRun(session, 'd', parse_request(params()), tracker_factory=Tracker)
    session._realtime_touches.clear()
    clock = [10.]
    run = TargetRun(session, 'd', parse_request(params(maxSeconds=1)), tracker_factory=Tracker, clock=lambda: clock[0])
    clock[0] = 11.1
    run.heartbeat()
    run.start()
    wait_for(lambda: not run.active)
    assert run.snapshot()['state'] == 'timeout'
    assert all(e['type'] == 'release' for _, e in session.events)


def test_pending_depth_blocks_and_bounded_timeout():
    class Guard:
        closed = False
        def __init__(self, *args):
            pass
        def evaluate(self, *args):
            return SimpleNamespace(dx=0, dy=0, state='awaiting_depth')
        def close(self):
            self.closed = True
    session = Session()
    clock = [1.]
    run = TargetRun(session, 'd', parse_request(params(avoidance={'backend': 'cpu'})),
                    tracker_factory=Tracker, guard_factory=Guard, clock=lambda: clock[0])
    run.start()
    wait_for(lambda: run.snapshot()['state'] == 'awaiting_depth')
    clock[0] = 11.1
    run.heartbeat()
    session.push(2)
    wait_for(lambda: not run.active)
    assert run.snapshot()['state'] == 'blocked'
    assert run.guard.closed
    assert all(e['type'] == 'release' for _, e in session.events)


def test_watchdog_releases_during_stalled_tracker():
    started, resume = threading.Event(), threading.Event()
    class Stalls(Tracker):
        count = 0
        def match(self, image):
            self.count += 1
            if self.count > 1:
                started.set()
                resume.wait(3)
            return super().match(image)
    session = Session()
    run = TargetRun(session, 'd', parse_request(params()), tracker_factory=Stalls)
    run.start()
    try:
        wait_for(lambda: run._held)
        session.push(2)
        assert started.wait(1)
        wait_for(lambda: not run._held)
        assert session.events[-1][1]['type'] == 'release'
    finally:
        resume.set()
        run.stop()


def test_manager_rejects_duplicate_device():
    manager = TargetManager(tracker_factory=Tracker)
    session = Session()
    try:
        first = manager.start(session, 'd', params())
        with pytest.raises(ValueError, match='已有'):
            manager.start(session, 'd', params())
        assert manager.get(first['runId']).owner.startswith('manual:')
        with pytest.raises(ValueError, match='不存在'):
            manager.get('missing')
    finally:
        manager.shutdown()
