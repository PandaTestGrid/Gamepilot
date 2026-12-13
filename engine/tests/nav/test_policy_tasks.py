"""Policy task preflight and planning contracts, using no real devices."""
import threading
import time
from types import SimpleNamespace
from typing import Any

import numpy as np
import pytest

from gamepilot.nav import policy_tasks

MAP = "00000000000040008000000000000001"


def config(kind: str = "nav_move_to") -> dict[str, Any]:
    raw = {"type": kind, "map_id": MAP, "tracking": {"roi": [0, 0, 1, 1]}, "timeout_ms": 1000}
    if kind == "nav_move_to":
        raw.update(waypoint_id="wp-a", joystick={"center": [.2, .8], "radius": .05},
                   follow={"steeringMode": "north-up"}, calibrated=True)
    return raw


def test_parse_config_copies_and_validates() -> None:
    raw = config()
    parsed = policy_tasks.parse_config(raw)
    raw["joystick"]["center"][0] = .9
    assert parsed["joystick"]["center"][0] == .2


@pytest.mark.parametrize("patch", [{"calibrated": False}, {"tracking": {"roi": [0, 0, 1, 1], "rotating": True}},
    {"timeout_ms": True}, {"grid_size": 0}, {"margin": 65}, {"unexpected": 1},
    {"follow": {"steeringMode": "camera-relative"}},
    *[{"facing": {"roi": [0, 0, 1, 1], **bad}} for bad in (
        {"radius": float("nan")}, {"radius": .01}, {"offset": 181}, {"clockwise": 1},
        {"tolerance": 1.0}, {"min_area": 3}, {"color": [1., 2, 3]}, {"unknown": 1},
        {"anchor": [2, 0]}, {"arrowRoi": [0, 0, 0, 1]})]])
def test_invalid_configs_fail_purely(patch: dict[str, Any]) -> None:
    with pytest.raises(ValueError):
        policy_tasks.parse_config({**config(), **patch})


def setup_probe(monkeypatch: pytest.MonkeyPatch) -> Any:
    image = np.zeros((32, 32, 3), np.uint8)
    session = SimpleNamespace(_stop=threading.Event(), _latest_frame=SimpleNamespace(index=1, ts=time.time(), image=image))
    monkeypatch.setattr(policy_tasks.store, "load_map", lambda _: (SimpleNamespace(waypoints=[]), image))
    monkeypatch.setattr(policy_tasks.tracking, "track", lambda *_: SimpleNamespace(x=4., y=6., score=.9))
    return session


def test_locate_is_input_free(monkeypatch: pytest.MonkeyPatch) -> None:
    session = setup_probe(monkeypatch)
    policy_tasks.PolicyNavigationTasks(session, generation=object(), is_current=lambda: True).execute(
        config("nav_locate"), threading.Event())


def test_missing_waypoint_fails_before_controller(monkeypatch: pytest.MonkeyPatch) -> None:
    session = setup_probe(monkeypatch)
    with pytest.raises(ValueError, match="路点不存在"):
        policy_tasks.PolicyNavigationTasks(session, generation=object(), is_current=lambda: True).execute(
            config(), threading.Event())


def test_cancel_and_stale_generation_prevent_map_access(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(policy_tasks.store, "load_map", lambda _: pytest.fail("stale run loaded map"))
    session = SimpleNamespace(_stop=threading.Event())
    for cancelled, current in [(True, True), (False, False)]:
        cancel = threading.Event()
        if cancelled:
            cancel.set()
        with pytest.raises(RuntimeError, match="过期"):
            policy_tasks.PolicyNavigationTasks(session, generation=object(), is_current=lambda current=current: current).execute(
                config("nav_locate"), cancel)
