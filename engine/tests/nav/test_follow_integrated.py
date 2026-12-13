"""Fake-session integrated route input safety; never operates devices."""
import time

import pytest

from gamepilot.nav import follow_avoidance
from gamepilot.nav.follow_config import parse_request
from gamepilot.nav.follow_runtime import FollowRun

from .test_follow_runtime import Session, params


def test_depth_requires_camera_relative_with_observed_facing():
    with pytest.raises(ValueError, match='深度避障需要'):
        parse_request(params(avoidance={'backend': 'cpu', 'config': {}}), 400, 200)


def test_integrated_hold_one_owner_and_pause_releases(monkeypatch):
    class Guard:
        def __init__(self, *args, **kwargs):
            pass

        def close(self):
            pass

    monkeypatch.setattr(follow_avoidance, 'DepthRouteGuard', Guard)
    request = parse_request(params(), 400, 200)
    from dataclasses import replace
    request = replace(request, avoidance={'backend': 'cpu', 'config': {}})
    session = Session()
    run = FollowRun(session, 'device', session.image, request)
    run._size = session.image.shape[:2]
    try:
        run._pulse(0, -1)
        run._pulse(1, 0)
        events = [event for _, event in session.events]
        assert sum(e.get('phase') == 'down' for e in events) == 1
        assert sum(e.get('phase') == 'move' for e in events) == 2
        assert not any(e.get('phase') == 'up' for e in events)
        assert len({owner for owner, _ in session.events}) == 1
        run.set_paused(True)
        assert session.events[-1][1]['type'] == 'release'
    finally:
        run._release()


def test_integrated_hold_expires_without_new_navigation_steps(monkeypatch):
    monkeypatch.setattr(follow_avoidance, 'DepthRouteGuard', lambda *a, **kw: object())
    from dataclasses import replace
    request = replace(parse_request(params(), 400, 200), avoidance={'backend': 'cpu', 'config': {}})
    session = Session()
    run = FollowRun(session, 'device', session.image, request)
    run._size = session.image.shape[:2]
    try:
        run._pulse(0, -1)
        deadline = time.monotonic() + 2
        while run._held and time.monotonic() < deadline:
            time.sleep(.01)
        assert not run._held
        assert session.events[-1][1]['type'] == 'release'
    finally:
        run._release()
