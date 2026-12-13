"""Native-mask command safety with fake sessions only; no real device input."""
from types import SimpleNamespace
from unittest.mock import Mock

import numpy as np
import pytest

from gamepilot.nav.follow_runtime import FollowManager
from gamepilot.rpc import nav_follow

from .test_follow_runtime import Session, params, pose, wait_for


def guard_for(monkeypatch, mask, margin=0):
    snapshot = SimpleNamespace(mask=mask, revision=1)
    monkeypatch.setattr(nav_follow.walkability, "load", lambda *a, **kw: snapshot)
    return nav_follow._motion_guard("map", {"margin": margin})


@pytest.mark.parametrize("value", [0, 1])
def test_corner_shortcut_stops_before_any_touch(monkeypatch, value):
    mask = np.zeros((100, 100), np.uint8)
    mask[8:13, 8:53] = 2
    mask[8:53, 48:53] = 2
    mask[11, 49] = value
    guard = guard_for(monkeypatch, mask)
    session = Session()
    # Within waypoint tolerance at the bend: follower advances to the vertical
    # segment, but this shortcut from the actual pose leaves the safe corridor.
    manager = FollowManager(tracker=lambda *args: pose(40, 10))
    request = params(route=[[40, 10], [50, 10], [50, 50]])
    status = manager.start(session, "d", session.image, request, motion_guard=guard)
    run = manager.get(status["runId"])
    session.push(2)
    wait_for(lambda: not run.active)
    assert run.snapshot()["state"] == "error"
    assert "未知或阻挡" in run.snapshot()["error"]
    assert run.snapshot()["targetIndex"] == 2
    assert all(event["type"] == "release" for _, event in session.events)
    manager.shutdown()


@pytest.mark.parametrize("pose_point", [(3, 3), (-.1, 4), (float("nan"), 4), (10, 4)])
def test_deviated_or_invalid_pose_cannot_escape_mask(monkeypatch, pose_point):
    mask = np.full((10, 10), 2, np.uint8)
    mask[3, 3] = 0
    guard = guard_for(monkeypatch, mask)
    with pytest.raises(ValueError):
        guard(pose_point, (8, 4))


def test_fractional_segment_and_corner_cells_are_not_rounded_away(monkeypatch):
    mask = np.full((10, 10), 2, np.uint8)
    mask[2, 1] = 1
    guard = guard_for(monkeypatch, mask)
    with pytest.raises(ValueError, match="阻挡"):
        guard((1.4, 1), (2, 8))
    with pytest.raises(ValueError, match="阻挡"):
        guard((1, 1), (2, 2))


def test_saved_margin_is_applied_without_mutating_native_mask(monkeypatch):
    mask = np.full((10, 10), 2, np.uint8)
    original = mask.copy()
    guard = guard_for(monkeypatch, mask, margin=1)
    with pytest.raises(ValueError, match="阻挡"):
        guard((0, 4), (8, 4))
    guard((2, 4), (7, 4))
    np.testing.assert_array_equal(mask, original)


def test_safe_command_uses_current_pose_and_actual_target(monkeypatch):
    session = Session()
    calls = []
    manager = FollowManager(tracker=lambda *args: pose(10.25, 10.5))
    status = manager.start(session, "d", session.image, params(),
                           motion_guard=lambda current, target: calls.append((current, target)))
    run = manager.get(status["runId"])
    session.push(2)
    wait_for(lambda: any(e.get("phase") == "move" for _, e in session.events))
    run.stop()
    assert calls == [((10.25, 10.5), (100, 10))]
    manager.shutdown()


def test_rpc_passes_guard_and_unchanged_localization_image(monkeypatch):
    from .test_follow_rpc import Server

    server = Server()
    image = np.zeros((100, 100, 3), np.uint8)
    original = image.copy()
    runtime = Mock()
    session = object()
    monkeypatch.setattr(nav_follow, "FollowManager", lambda: runtime)
    monkeypatch.setattr(nav_follow.store, "load_map", lambda *a: (None, image))
    monkeypatch.setattr(nav_follow.walkability_route, "validate_follow", lambda *a: 1)
    monkeypatch.setattr(nav_follow.walkability, "guard", lambda *a: lambda: None)
    guard_for(monkeypatch, np.full((100, 100), 2, np.uint8))
    nav_follow.register(server, SimpleNamespace(get=lambda *a: session))
    request = {"deviceId": "d", "id": "map", "margin": 1}
    server.methods["nav.follow.start"](request)
    args, kwargs = runtime.start.call_args
    assert args[0] is session and args[2] is image
    kwargs["motion_guard"]((10, 10), (80, 10))
    with pytest.raises(ValueError):
        kwargs["motion_guard"]((0, 10), (80, 10))
    np.testing.assert_array_equal(image, original)
