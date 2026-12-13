"""Camera actuator tests operate fake inputs only."""
import threading

import pytest

from gamepilot.nav.target_camera import CameraConfig, camera_drag, camera_movement


class Stop:
    def __init__(self):
        self.stopped = False
        self.waits = []

    def is_set(self):
        return self.stopped

    def wait(self, seconds):
        self.waits.append(seconds)
        return self.stopped


class Session:
    def __init__(self, fail=None, stop=None):
        self.events = []
        self.fail = fail
        self.stop = stop

    def realtime_input(self, owner, event):
        self.events.append((owner, event))
        if self.stop and event['phase'] == 'down':
            self.stop.stopped = True
        if event['phase'] == self.fail:
            raise RuntimeError('failed ' + self.fail)


def config(**patch):
    return CameraConfig.from_dict({'roi': [.6, .2, .3, .4], **patch})


def test_normalized_region_center_and_defaults():
    cfg = config()
    assert cfg.center == pytest.approx((.75, .4))
    assert cfg.max_step == .04
    assert camera_movement(cfg, .8) == pytest.approx((.75, .4, .71, .4))
    assert camera_movement(cfg, .2) == pytest.approx((.75, .4, .79, .4))
    assert camera_movement(config(invertX=True), .8)[2] == pytest.approx(.79)


@pytest.mark.parametrize('x', [.42, .5, .58])
def test_deadzone_skips_input(x):
    session, stop = Session(), Stop()
    assert not camera_drag(session, 'manual:test', config(), x, stop)
    assert session.events == []


def test_same_owner_pointer_one_and_bounded_wait():
    session, stop = Session(), Stop()
    assert camera_drag(session, 'manual:target', config(), .9, stop)
    assert [e['phase'] for _, e in session.events] == ['down', 'move', 'up']
    assert all(owner == 'manual:target' and e['pointerId'] == 1 for owner, e in session.events)
    assert stop.waits == [.08]


def test_tiny_roi_clamps_endpoints():
    cfg = config(roi=[.4, .2, .01, .1], maxStep=.15)
    movement = camera_movement(cfg, 1)
    assert movement[0] == pytest.approx(.405)
    assert movement[2] == .4


def test_pre_cancel_no_input():
    stop = threading.Event()
    stop.set()
    session = Session()
    assert not camera_drag(session, 'owner', config(), .8, stop)
    assert not session.events


def test_cancel_after_down_still_lifts_pointer():
    stop = Stop()
    session = Session(stop=stop)
    assert not camera_drag(session, 'owner', config(), .8, stop)
    assert [e['phase'] for _, e in session.events] == ['down', 'up']
    assert stop.waits == []


@pytest.mark.parametrize('phase', ['down', 'move', 'up'])
def test_errors_propagate_and_up_always_attempted(phase):
    session = Session(fail=phase)
    with pytest.raises(RuntimeError, match='failed ' + phase):
        camera_drag(session, 'owner', config(), .8, Stop())
    assert session.events[-1][1]['phase'] == 'up'


@pytest.mark.parametrize('patch', [
    {'roi': None}, {'roi': [0, 0, 0, .1]}, {'roi': [.9, 0, .2, .1]},
    {'roi': [False, 0, .1, .1]}, {'invertX': 1}, {'maxStep': .009},
    {'maxStep': .151}, {'maxStep': float('nan')}, {'unknown': 1},
])
def test_invalid_config(patch):
    with pytest.raises(ValueError):
        config(**patch)


@pytest.mark.parametrize('x', [None, True, -.01, 1.01, float('inf')])
def test_invalid_target_does_not_touch(x):
    session = Session()
    with pytest.raises(ValueError):
        camera_drag(session, 'owner', config(), x, Stop())
    assert session.events == []
