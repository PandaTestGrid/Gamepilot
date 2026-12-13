"""RPC contract tests with fake registry, store and session; no device IO."""

import time
from types import SimpleNamespace
from unittest.mock import Mock

import numpy as np
import pytest

from gamepilot.nav.tracking import TrackingResult
from gamepilot.rpc import nav_follow


class Server:
    def __init__(self):
        self.methods = {}

    def method(self, name):
        def register(handler):
            self.methods[name] = handler
            return handler

        return register


@pytest.fixture
def rpc(monkeypatch):
    server = Server()
    session = object()
    image = np.zeros((100, 100, 3), np.uint8)
    manager = SimpleNamespace(get=Mock(return_value=session))
    runtime = Mock()
    snapshot = {"runId": "abc", "state": "running", "active": True}
    runtime.start.return_value = snapshot
    runtime.get.return_value.snapshot.return_value = snapshot
    runtime.get.return_value.stop.return_value = {**snapshot, "active": False}
    runtime.get.return_value.set_paused.return_value = {**snapshot, "state": "paused"}
    monkeypatch.setattr(nav_follow, "FollowManager", lambda: runtime)
    monkeypatch.setattr(nav_follow.store, "load_map", Mock(return_value=(None, image)))
    monkeypatch.setattr(nav_follow.walkability_route, "validate_follow", Mock(return_value=1))
    monkeypatch.setattr(nav_follow.walkability, "guard", Mock(return_value=lambda: None))
    monkeypatch.setattr(nav_follow, "_motion_guard", Mock(return_value=lambda *_: None))
    nav_follow.register(server, manager)
    return server.methods, runtime, manager, session, image


def test_start_delegates_and_returns_snapshot(rpc):
    methods, runtime, manager, session, image = rpc
    params = {"deviceId": "dev", "id": "map", "route": [[0, 0]]}
    assert methods["nav.follow.start"](params)["runId"] == "abc"
    runtime.start.assert_called_once_with(session, "dev", image, params, safety_guard=nav_follow.walkability.guard.return_value, motion_guard=nav_follow._motion_guard.return_value)
    manager.get.assert_called_once_with("dev")


def test_status_stop_pause_direct_snapshots(rpc):
    methods, runtime, *_ = rpc
    assert methods["nav.follow.status"]({"runId": "abc"})["active"]
    assert not methods["nav.follow.stop"]({"runId": "abc"})["active"]
    assert methods["nav.follow.pause"]({"runId": "abc", "paused": True})["state"] == "paused"
    runtime.get.return_value.set_paused.assert_called_once_with(True)


@pytest.mark.parametrize("bad", [None, 0, "true", []])
def test_pause_requires_boolean(rpc, bad):
    methods, runtime, *_ = rpc
    with pytest.raises(ValueError):
        methods["nav.follow.pause"]({"runId": "abc", "paused": bad})
    runtime.get.assert_not_called()


@pytest.mark.parametrize("found", [None, SimpleNamespace(x=4, y=5, score=0.9)])
def test_probe_never_starts_input(rpc, monkeypatch, found):
    methods, runtime, *_ = rpc
    monkeypatch.setattr(nav_follow, "latest_frame", lambda session: SimpleNamespace(image="frame", ts=time.time()))
    recorder = Mock()
    monkeypatch.setattr(nav_follow.localization_diagnostics, 'record_probe', recorder)
    diagnostic = Mock(return_value=TrackingResult(found, "no_match" if found is None else None))
    monkeypatch.setattr(nav_follow.tracking, "track_diagnostic", diagnostic)
    result = methods["nav.follow.probe"]({"deviceId": "dev", "id": "map", "tracking": {"roi": [0, 0, 1, 1]}})
    recorder.assert_called_once()
    assert recorder.call_args.args[0] == 'map'
    assert recorder.call_args.args[-1]['found'] == (found is not None)
    assert result.pop('diagnostics') == {}
    assert isinstance(result.pop('frameTs'), float)
    assert 0 <= result.pop('frameAgeMs') < 800
    assert result == (
        {"found": False, "reason": "no_match"} if found is None else {"found": True, "x": 4, "y": 5, "score": 0.9}
    )
    diagnostic.assert_called_once()
    runtime.start.assert_not_called()


@pytest.mark.parametrize(
    "reason",
    [
        "invalid_image",
        "roi_too_small",
        "scale_out_of_bounds",
        "insufficient_mask",
        "low_texture",
        "no_match",
        "ambiguous",
    ],
)
def test_probe_forwards_rejection_reason_without_input(rpc, monkeypatch, reason):
    methods, runtime, *_ = rpc
    monkeypatch.setattr(nav_follow, "latest_frame", lambda session: SimpleNamespace(image="frame", ts=time.time()))
    diagnostic = Mock(return_value=TrackingResult(None, reason))
    monkeypatch.setattr(nav_follow.tracking, "track_diagnostic", diagnostic)
    result = methods["nav.follow.probe"]({"deviceId": "dev", "id": "map", "tracking": {"roi": [0, 0, 1, 1]}})
    assert result['found'] is False and result['reason'] == reason
    assert result['diagnostics'] == {}
    assert 'x' not in result and 'y' not in result
    assert 0 <= result['frameAgeMs'] < 800
    diagnostic.assert_called_once()
    runtime.start.assert_not_called()


def test_probe_stale_frame_keeps_existing_exception_after_matching(rpc, monkeypatch):
    methods, runtime, *_ = rpc
    clock = [100.0]
    monkeypatch.setattr(nav_follow.time, "time", lambda: clock[0])
    monkeypatch.setattr(nav_follow, "latest_frame", lambda session: SimpleNamespace(image="frame", ts=100.0))

    def diagnostic(*args):
        clock[0] = 101.0
        return TrackingResult(None, "low_texture")

    monkeypatch.setattr(nav_follow.tracking, "track_diagnostic", diagnostic)
    with pytest.raises(ValueError, match="定位画面已过期"):
        methods["nav.follow.probe"]({"deviceId": "dev", "id": "map", "tracking": {"roi": [0, 0, 1, 1]}})
    runtime.start.assert_not_called()


def test_probe_invalid_tracking_rejected(rpc):
    methods, runtime, *_ = rpc
    with pytest.raises(ValueError):
        methods["nav.follow.probe"](
            {"deviceId": "dev", "id": "map", "tracking": {"roi": [0, 0, 1, 1], "rotating": True}}
        )
    runtime.start.assert_not_called()
