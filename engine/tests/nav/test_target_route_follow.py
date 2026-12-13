"""TargetRun in route mode with a stub guard: wiring, snapshot payload and per-cause limits."""
from __future__ import annotations

import time
from types import SimpleNamespace
from typing import ClassVar

import pytest

from gamepilot.nav.target_runtime import TargetRun, parse_request

from .test_follow_runtime import Session, wait_for

TEMPLATE = {"mode": "semantic", "conf": .25, "textPrompts": [], "examples": [],
            "walkable": {"classes": ["road"], "frames": 3, "key": "route:d"}}
ROUTE = {"segmentation": TEMPLATE, "groundClasses": ["road"], "blockedClasses": ["wall"], "feet": [.5, .9]}


def params(**patch):
    return {"forwardOnly": True, "calibrated": True, "joystick": {"center": [.2, .7], "radius": .08},
            "avoidance": {"backend": "cpu", "config": {"maskEnabled": False}}, "routeFollow": ROUTE, **patch}


class StubGuard:
    warmup_seconds = 60.0
    built: ClassVar[list[tuple]] = []
    result_override: ClassVar[SimpleNamespace | None] = None

    def __init__(self, avoidance, route, target_id):
        StubGuard.built.append((avoidance, route, target_id))
        self.closed = False
        self.result = StubGuard.result_override or SimpleNamespace(dx=0.0, dy=-1.0, state="route", latency=.25,
                                      analysis={"decision": "route", "reason": "route_ok", "left": {}, "center": {}, "right": {}})

    def evaluate(self, frame, dx, dy):
        return self.result

    def invalidate(self):
        pass

    def view(self):
        return {"status": "ok", "points": [[.5, .9], [.5, .2]], "command": [0.0, -1.0]}

    def close(self):
        self.closed = True


@pytest.fixture(autouse=True)
def _reset():
    StubGuard.built = []
    StubGuard.result_override = None


def test_route_follow_is_validated_at_start():
    parsed = parse_request(params())
    assert parsed["routeFollow"]["ground"] == ("road",) and parsed["routeFollow"]["blocked"] == ("wall",)
    assert parsed["routeFollow"]["feet"] == (.5, .9)
    assert parse_request({k: v for k, v in params().items() if k != "routeFollow"})["routeFollow"] is None


@pytest.mark.parametrize("patch", [
    {"forwardOnly": False, "targetRoi": [.2, .2, .1, .1]},   # needs the no-target mode
    {"avoidance": None},                                      # the avoidance settings are required
    {"routeFollow": {**ROUTE, "feet": [2, 2]}},
    {"routeFollow": {**ROUTE, "groundClasses": []}},
])
def test_route_follow_without_its_prerequisites_is_refused(patch):
    body = {k: v for k, v in params(**patch).items() if v is not None}
    with pytest.raises(ValueError):
        parse_request(body)


def start(clock=None, **patch):
    session = Session()
    kwargs = {"clock": (lambda: clock[0])} if clock else {}
    run = TargetRun(session, "d", parse_request(params(**patch)), route_guard_factory=StubGuard, **kwargs)
    run.start()
    return session, run


def test_the_route_guard_is_built_from_the_users_configuration_and_drives_the_keys():
    session, run = start()
    try:
        wait_for(lambda: any(e.get("phase") == "move" for _, e in session.events))
        avoidance, route, target_id = StubGuard.built[0]
        assert avoidance["config"]["maskEnabled"] is False and avoidance["backend"] == "cpu"
        assert route["ground"] == ("road",) and route["feet"] == (.5, .9)
        assert target_id == "route:" + run.run_id
        assert run.snapshot()["state"] == "route"
    finally:
        assert not run.stop()["active"]
    assert session.events[-1][1] == {"type": "release"}
    assert run.guard.closed


def test_snapshot_carries_the_followed_route_and_the_avoidance_report():
    _session, run = start()
    try:
        wait_for(lambda: run.snapshot()["state"] == "route")
        snapshot = run.snapshot()
        assert snapshot["route"] == {"status": "ok", "points": [[.5, .9], [.5, .2]], "command": [0.0, -1.0]}
        assert snapshot["avoidance"]["decision"] == "route" and snapshot["avoidance"]["latencyMs"] == 250
    finally:
        run.stop()


class PlainGuard:
    """Like DepthRouteGuard: arbitrates, but has no route to describe."""

    def __init__(self, config):
        self.closed = False

    def evaluate(self, frame, dx, dy):
        return SimpleNamespace(dx=0.0, dy=-1.0, state="following", latency=None, analysis=None)

    def close(self):
        self.closed = True


def test_a_run_whose_guard_has_no_route_reports_none():
    session = Session()
    body = {"forwardOnly": True, "calibrated": True, "joystick": {"center": [.2, .7], "radius": .08}, "avoidance": {"backend": "cpu"}}
    run = TargetRun(session, "d", parse_request(body), guard_factory=PlainGuard)
    run.start()
    try:
        wait_for(lambda: run.snapshot()["state"] == "following")
        assert run.snapshot()["route"] is None
    finally:
        run.stop()


def stuck(clock, state, analysis=None, latency=None):
    # Decided before the run starts, so its very first frame already sees this result.
    StubGuard.result_override = SimpleNamespace(dx=0.0, dy=0.0, state=state, latency=latency, analysis=analysis)
    return start(clock)


def finish(session, run, clock, at):
    clock[0] = at
    run.heartbeat()
    session.push(2)
    wait_for(lambda: not run.active)
    return run.snapshot()


def test_missing_route_gives_up_after_the_normal_limit_and_names_the_planner_reason():
    clock = [1.]
    session, run = stuck(clock, "no_route", {"decision": "stop", "reason": "no_route", "routeReason": "人物脚底前方未识别到路面"})
    wait_for(lambda: run.snapshot()["state"] == "no_route")
    snapshot = finish(session, run, clock, 11.1)
    assert snapshot["state"] == "blocked"
    assert "规划不出路线" in snapshot["error"] and "人物脚底前方未识别到路面" in snapshot["error"]


def test_a_measured_obstacle_names_the_sector():
    clock = [1.]
    session, run = stuck(clock, "blocked", {"decision": "stop", "reason": "near_left"})
    wait_for(lambda: run.snapshot()["state"] == "blocked")
    assert "左侧近处有障碍" in finish(session, run, clock, 11.1)["error"]


def test_model_warm_up_gets_a_longer_grace_than_an_obstacle():
    clock = [1.]
    session, run = stuck(clock, "awaiting_depth")
    wait_for(lambda: run.snapshot()["state"] == "awaiting_depth")
    # Past the normal 10 s limit: both models are still loading, so the run keeps waiting.
    clock[0] = 12.
    run.heartbeat()
    session.push(2)
    wait_for(lambda: run.snapshot()["elapsedMs"] >= 11000)
    assert run.active and run.snapshot()["state"] == "awaiting_depth"
    snapshot = finish(session, run, clock, 62.)
    assert snapshot["state"] == "blocked" and "没有返回" in snapshot["error"]


def test_end_to_end_the_held_keys_follow_the_planned_route():
    """Real run + real guard + real planner; only the depth/segmentation sensors are faked."""
    from gamepilot.nav.route_follow import RouteFollowGuard

    from .test_route_follow import sensed

    def wide_road(image):
        result = sensed()
        result.rgba[:] = 0
        result.rgba[20:, 20:150] = (40, 220, 40, 255)
        return result

    def factory(avoidance, route, target_id):
        return RouteFollowGuard(avoidance, route, target_id=target_id, sense=wide_road)

    # Feet on the right of a wide road, screen centre ahead: the route has to bend left.
    session = Session()
    run = TargetRun(session, "d", parse_request(params(routeFollow={**ROUTE, "feet": [.9, .9]})), route_guard_factory=factory)
    run.start()
    try:
        index = 1
        deadline = time.monotonic() + 5
        while not any(e.get("phase") == "move" for _, e in session.events):
            assert time.monotonic() < deadline, "the run never pressed a key"
            index += 1
            session.push(index)  # a fresh frame each pass: the guard plans one, the next one is acted on
            time.sleep(.05)
        move = next(e for _, e in session.events if e.get("phase") == "move")
        assert move["x"] < .2 and move["y"] < .7  # joystick pushed up-left of its centre
        snapshot = run.snapshot()
        assert snapshot["route"]["status"] == "ok" and snapshot["route"]["command"] == [-1.0, -1.0]
        assert snapshot["state"] == "route" and snapshot["avoidance"]["decision"] == "route"
    finally:
        run.stop()
    assert session.events[-1][1] == {"type": "release"}
