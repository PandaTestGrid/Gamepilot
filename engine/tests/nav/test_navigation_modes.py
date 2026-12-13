"""Cross-mode ownership and actual target camera integration, fake sessions only."""
import pytest

from gamepilot.nav import input_reservation
from gamepilot.nav.target_runtime import TargetRun, parse_request

from .test_follow_runtime import Session, wait_for
from .test_target_runtime import Tracker, params


def test_target_waiting_depth_cannot_take_reserved_route_device():
    session = Session()
    input_reservation.claim('cross-mode', 'route-owner')
    run = TargetRun(session, 'cross-mode', parse_request(params()), tracker_factory=Tracker)
    try:
        with pytest.raises(ValueError, match='导航执行'):
            run.start()
        assert not session.events
    finally:
        input_reservation.release('cross-mode', 'route-owner')


def test_target_camera_uses_pointer_one_then_forward_joystick_same_owner():
    class Moving(Tracker):
        calls = 0
        def match(self, image):
            self.calls += 1
            return {'found': True, 'x': .75 if self.calls == 1 else .5, 'y': .3}
    session = Session()
    run = TargetRun(session, 'camera-integrated', parse_request(params(camera={'roi': [.6, .2, .3, .4]})), tracker_factory=Moving)
    run.start()
    try:
        wait_for(lambda: any(e.get('phase') == 'up' and e.get('pointerId') == 1 for _, e in session.events))
        assert not any(e.get('phase') == 'down' and e.get('pointerId') == 0 for _, e in session.events)
        session.push(2)
        wait_for(lambda: any(e.get('phase') == 'move' and e.get('pointerId') == 0 for _, e in session.events))
        assert len({owner for owner, _ in session.events}) == 1
    finally:
        run.stop()


def test_configured_heading_loss_prevents_any_target_movement(monkeypatch):
    from gamepilot.nav import facing
    monkeypatch.setattr(facing, 'detect_facing', lambda *args: None)
    session = Session()
    run = TargetRun(session, 'heading-lost', parse_request(params(facing={'roi': [.05, .05, .2, .2]})), tracker_factory=Tracker)
    run.start()
    wait_for(lambda: not run.active)
    assert '朝向感知丢失' in run.snapshot()['error']
    assert all(event['type'] == 'release' for _, event in session.events)


def test_failed_release_keeps_mode_reservation_until_successful_stop_retry():
    session = Session()
    run = TargetRun(session, 'release-retry', parse_request(params()), tracker_factory=Tracker)
    run.start()
    wait_for(lambda: run._held)
    original = session.realtime_input
    def failing(owner, event):
        if event['type'] == 'release':
            raise RuntimeError('release blocked')
        return original(owner, event)
    session.realtime_input = failing
    result = run.stop()
    assert result['active']
    with pytest.raises(ValueError, match='导航执行'):
        input_reservation.claim('release-retry', 'next-mode')
    session.realtime_input = original
    assert not run.stop()['active']
    input_reservation.claim('release-retry', 'next-mode')
    input_reservation.release('release-retry', 'next-mode')
