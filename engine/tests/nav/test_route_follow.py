"""RouteFollowGuard with the real planner on a synthetic road; only the sensors are faked."""
from __future__ import annotations

import itertools
import threading
import time

import numpy as np
import pytest

from gamepilot.core import depth_avoidance
from gamepilot.core.depth_worker import DepthBusyError
from gamepilot.core.frame import Frame
from gamepilot.core.segmentation import SegmentationBusyError
from gamepilot.nav.follow_avoidance import MAX_DEPTH_AGE
from gamepilot.nav.route_follow import RouteFollowGuard
from gamepilot.nav.route_follow_config import parse_route_follow
from gamepilot.nav.route_follow_sensors import Sensed

W, H = 160, 90
TEMPLATE = {"mode": "semantic", "conf": .25, "textPrompts": [], "examples": [],
            "walkable": {"classes": ["road"], "frames": 3, "key": "route:d"}}


def route_config(**patch):
    return parse_route_follow({"segmentation": TEMPLATE, "groundClasses": ["road"], "blockedClasses": [], "feet": [.5, .9], **patch})


def avoidance(**config):
    return {"backend": "cpu", "config": {"maskEnabled": False, **config}}


def sensed(road=True, center=None):
    rgba = np.zeros((H, W, 4), np.uint8)
    if road:
        rgba[20:, 20:140] = (40, 220, 40, 255)
    depth = np.full((36, 64), .5, np.float32)
    analysis = depth_avoidance.analyze(depth, {"maskEnabled": False})
    if center is not None:
        analysis["center"] = center
    return Sensed(depth=depth, analysis=analysis, depth_image="data:image/png;base64,D", avoidance_image="data:image/png;base64,A",
                  rgba=rgba, classes=[{"label": "road", "color": "#28dc28"}])


def frame(ts=None, index=1):
    return Frame(np.zeros((H, W, 3), np.uint8), (W, H), ts=time.time() if ts is None else ts, index=index)


def settle(guard, timeout=3):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        with guard._condition:
            if guard._latest is not None or guard._error is not None:
                return
        time.sleep(.01)
    pytest.fail("guard produced no result")


def guard_for(sense, route=None, plan=None, **options):
    return RouteFollowGuard(avoidance(), route or route_config(), target_id="route:t", sense=sense, plan=plan, **options)


def pump(guard, condition, timeout=3):
    """Feed a fresh frame every pass, as the run loop does, until `condition(result)` holds."""
    deadline = time.monotonic() + timeout
    while True:
        result = guard.evaluate(frame(), 0, -1)
        if condition(result):
            return result
        if time.monotonic() > deadline:
            pytest.fail(f"condition never held, last state {result.state}")
        time.sleep(.02)


def drive(guard):
    """Feed frames until the first plan has landed, and return the result for it."""
    return pump(guard, lambda result: result.state != "awaiting_depth")


def test_follows_the_planned_route_not_the_callers_wish():
    guard = guard_for(lambda image: sensed())
    try:
        first = guard.evaluate(frame(), 0, -1)
        assert first.state == "awaiting_depth"
        settle(guard)
        result = guard.evaluate(frame(), 1, 1)  # the caller's (1, 1) is ignored
        assert result.state == "route"
        assert (result.dx, result.dy) == (0.0, -1.0)
        assert result.analysis["decision"] == "route" and result.analysis["reason"] == "route_ok"
        assert result.latency is not None and result.latency >= 0
    finally:
        guard.close()


def test_view_describes_the_route_that_is_followed():
    guard = guard_for(lambda image: sensed())
    try:
        drive(guard)
        view = guard.view()
        assert view["status"] == "ok" and len(view["points"]) >= 2
        assert view["goal"][0] == pytest.approx(.5, abs=.02)
        assert view["command"] == [0.0, -1.0]
        assert view["size"] == [W, H] and view["depthSize"] == [64, 36]
        assert view["grid"]["width"] * view["grid"]["height"] == len(__import__("base64").b64decode(view["grid"]["data"]))
        assert view["depthImage"].startswith("data:image/png") and view["avoidanceImage"].startswith("data:image/png")
        assert view["ageMs"] >= 0 and view["latencyMs"] >= 0
    finally:
        guard.close()


def test_view_is_none_before_the_first_plan():
    guard = guard_for(lambda image: sensed())
    try:
        assert guard.view() is None
    finally:
        guard.close()


def test_no_road_stops_with_a_reason_instead_of_guessing():
    guard = guard_for(lambda image: sensed(road=False))
    try:
        result = drive(guard)
        assert result.state == "no_route" and (result.dx, result.dy) == (0, 0)
        assert result.analysis["reason"] == "no_route" and result.analysis["routeReason"]
        assert guard.view()["status"] != "ok" and guard.view()["points"] == []
    finally:
        guard.close()


def near_blob_sensed():
    """A close wall dead ahead: segmentation calls it blocked, depth calls it near, no depth jump."""
    depth = np.full((36, 64), .5, np.float32)
    depth[10:25, 24:40] = .76                      # far = 24 <= nearThreshold 25
    base = sensed()
    rgba = base.rgba.copy()
    rgba[28:62, 60:100] = (255, 0, 0, 255)         # x .375..625, y .31..69
    analysis = depth_avoidance.analyze(depth, {"maskEnabled": False})
    return Sensed(depth=depth, analysis=analysis, depth_image=base.depth_image, avoidance_image=base.avoidance_image,
                  rgba=rgba, classes=[*base.classes, {"label": "wall", "color": "#ff0000"}])


def test_a_close_non_ground_obstacle_is_routed_around_with_room_to_spare():
    guard = guard_for(lambda image: near_blob_sensed())
    try:
        result = drive(guard)
        view = guard.view()
        # The planner went around it, so the run keeps moving instead of being vetoed in place.
        assert result.state == "route" and view["status"] == "ok"
        wall = (.375, .31, .625, .69)
        assert not any(wall[0] <= x <= wall[2] and wall[1] <= y <= wall[3] for x, y in view["points"])
        # And it keeps a berth: nowhere near hugging the wall.
        gaps = [max(wall[0] - x, x - wall[2], 0) for x, y in view["points"] if wall[1] <= y <= wall[3]]
        assert gaps and min(gaps) > .03
    finally:
        guard.close()


def test_a_floor_that_reads_near_does_not_stop_the_run():
    # The reported failure: depth is relative, so the ground in front of the character reads near
    # (all red), and the run answered "no route" and never moved.
    depth = np.tile(np.linspace(.3, .97, 36, dtype=np.float32)[:, None], (1, 64))
    base = sensed()
    frame_sensed = Sensed(depth=depth, analysis=depth_avoidance.analyze(depth, {"maskEnabled": False}),
                          depth_image=base.depth_image, avoidance_image=base.avoidance_image, rgba=base.rgba, classes=base.classes)
    guard = guard_for(lambda image: frame_sensed)
    try:
        result = drive(guard)
        assert result.state == "route" and guard.view()["status"] == "ok"
        assert (result.dx, result.dy) == (0.0, -1.0)
        assert guard.view()["groundMesh"].startswith("M")   # and its grid is drawn
    finally:
        guard.close()


def test_the_view_says_why_the_character_is_or_is_not_moving():
    guard = guard_for(lambda image: sensed())
    try:
        assert guard.view() is None
        drive(guard)
        assert guard.view()["control"] == {"state": "route", "reason": "route_ok", "routeReason": "", "latencyMs": guard.view()["control"]["latencyMs"]}
    finally:
        guard.close()
    nothing = guard_for(lambda image: sensed(road=False))
    try:
        drive(nothing)
        control = nothing.view()["control"]
        assert control["state"] == "no_route" and control["reason"] == "no_route" and control["routeReason"]
    finally:
        nothing.close()


def test_the_view_reports_stale_depth_with_its_latency():
    guard = guard_for(lambda image: sensed())
    try:
        current = frame()
        guard.evaluate(current, 0, -1)
        settle(guard)
        later = Frame(current.image, current.size, ts=current.ts + MAX_DEPTH_AGE + .5, index=2)
        guard._clock = lambda: later.ts
        guard.evaluate(later, 0, -1)
        control = guard.view()["control"]
        assert control["state"] == "stale_depth" and control["latencyMs"] is not None
    finally:
        guard.close()


def test_unobserved_sector_is_not_an_obstacle():
    # The character mask can hide the screen centre. Unknown must not freeze the run.
    hidden = {"distance": None, "blockedRatio": None, "warningRatio": None, "validRatio": 0.0}
    guard = guard_for(lambda image: sensed(center=hidden))
    try:
        assert drive(guard).state == "route"
    finally:
        guard.close()


def test_stale_result_never_moves():
    guard = guard_for(lambda image: sensed())
    try:
        current = frame()
        guard.evaluate(current, 0, -1)
        settle(guard)
        later = Frame(current.image, current.size, ts=current.ts + MAX_DEPTH_AGE + .5, index=2)
        guard._clock = lambda: later.ts
        result = guard.evaluate(later, 0, -1)
        assert result.state == "stale_depth" and (result.dx, result.dy) == (0, 0)
    finally:
        guard.close()


@pytest.mark.parametrize("busy", [DepthBusyError("忙"), SegmentationBusyError("忙")])
def test_contention_with_a_preview_drops_one_frame_without_poisoning_the_run(busy):
    calls = []

    def sense(image):
        calls.append(1)
        if len(calls) == 1:
            raise busy
        return sensed()

    guard = guard_for(sense)
    try:
        # Never raises, and a later frame is planned even though the first one was dropped.
        assert pump(guard, lambda result: result.state == "route").state == "route"
        assert len(calls) >= 2
    finally:
        guard.close()


def test_other_errors_surface_to_the_run():
    def sense(image):
        raise ValueError("深度图尺寸与数据不符")

    guard = guard_for(sense)
    try:
        guard.evaluate(frame(), 0, -1)
        settle(guard)
        with pytest.raises(ValueError, match="深度图尺寸"):
            guard.evaluate(frame(), 0, -1)
    finally:
        guard.close()


def wait_until(condition, timeout=3):
    deadline = time.monotonic() + timeout
    while not condition():
        if time.monotonic() > deadline:
            pytest.fail("condition timed out")
        time.sleep(.01)


def test_last_goal_is_offered_to_the_next_plan_until_invalidated():
    from gamepilot.nav.forward_route import plan_forward_route
    seen = []

    def recording(*args, **kwargs):
        seen.append(kwargs.get("previous_goal"))
        return plan_forward_route(*args, **kwargs)

    guard = guard_for(lambda image: sensed(), plan=recording)
    try:
        drive(guard)
        first_goal = guard.view()["goal"]
        pump(guard, lambda result: len(seen) >= 2)
        assert seen[0] is None and seen[1] == pytest.approx(first_goal, abs=1e-3)
        guard.invalidate()
        pump(guard, lambda result: len(seen) >= 3)
        assert seen[2] is None
    finally:
        guard.close()


@pytest.mark.parametrize(("config", "expected"), [
    ({"maskEnabled": False}, None),
    ({"maskLeft": .3, "maskRight": .6, "maskTop": .4, "maskBottom": .95}, (.3, .4, .6, .95)),
])
def test_character_mask_is_the_users_avoidance_mask(config, expected):
    from gamepilot.nav.forward_route import plan_forward_route
    configs = []

    def recording(*args, **kwargs):
        configs.append(args[4])
        return plan_forward_route(*args, **kwargs)

    guard = RouteFollowGuard({"backend": "cpu", "config": config}, route_config(), target_id="t", sense=lambda image: sensed(), plan=recording)
    try:
        drive(guard)
        assert configs[0].self_mask == expected
        assert configs[0].ground_classes == ("road",)
    finally:
        guard.close()


def test_close_stops_the_thread_and_reports_closed():
    guard = guard_for(lambda image: sensed())
    drive(guard)
    guard.close()
    guard._thread.join(2)
    assert not guard._thread.is_alive()
    assert guard.evaluate(frame(), 0, -1).state == "closed"


# --- configuration -------------------------------------------------------------------------------

def test_config_converts_exclusions_and_keeps_the_template():
    parsed = route_config(segmentation={**TEMPLATE, "exclusions": [[.1, .2, .3, .4]]})
    assert parsed["exclusions"] == ((.1, .2, pytest.approx(.4), pytest.approx(.6)),)
    assert parsed["ground"] == ("road",) and parsed["feet"] == (.5, .9)
    assert "image" not in parsed["segmentation"] and parsed["segmentation"]["mode"] == "semantic"


@pytest.mark.parametrize("patch", [
    {"feet": [1.5, .5]}, {"feet": [.5]}, {"feet": [True, .5]}, {"feet": None},
    {"groundClasses": []}, {"groundClasses": [""]}, {"blockedClasses": "wall"}, {"bogus": 1},
    {"segmentation": {**TEMPLATE, "mode": "unknown"}}, {"segmentation": "x"},
])
def test_invalid_config_is_rejected_at_start(patch):
    with pytest.raises(ValueError):
        route_config(**patch)


# --- load: one frame in flight, bounded rate, measured stages --------------------------------------

def test_frames_are_not_copied_or_queued_while_the_worker_is_busy():
    from gamepilot.nav import route_follow
    gate, entered, calls = threading.Event(), threading.Event(), []

    def slow(image):
        calls.append(1)
        entered.set()
        assert gate.wait(3)
        return sensed()

    guard = guard_for(slow)
    try:
        guard.evaluate(frame(), 0, -1)
        assert entered.wait(2)
        taken = guard._submitted
        for _ in range(30):  # a 30 fps stream while the first frame is still being processed
            guard.evaluate(frame(), 0, -1)
            time.sleep(.001)
        assert guard._pending is None and guard._submitted == taken
        assert len(calls) == 1
        gate.set()
        assert route_follow.MIN_PLAN_INTERVAL > 0
    finally:
        gate.set()
        guard.close()


def test_plan_rate_is_bounded_even_when_the_models_are_instant():
    from gamepilot.nav import route_follow
    calls = []

    def instant(image):
        calls.append(time.monotonic())
        return sensed()

    guard = guard_for(instant)
    try:
        started = time.monotonic()
        while time.monotonic() - started < .45:
            guard.evaluate(frame(), 0, -1)
            time.sleep(.005)
        # Without the bound this would be ~90 plans (one per loop pass).
        assert 2 <= len(calls) <= int(.45 / route_follow.MIN_PLAN_INTERVAL) + 2
        gaps = [b - a for a, b in itertools.pairwise(calls)]
        assert min(gaps) >= route_follow.MIN_PLAN_INTERVAL * .8
    finally:
        guard.close()


def test_a_slow_model_gets_no_extra_wait_on_top_of_its_latency():
    calls = []

    def slow(image):
        calls.append(time.monotonic())
        time.sleep(.15)  # slower than the interval
        return sensed()

    guard = guard_for(slow)
    try:
        started = time.monotonic()
        while time.monotonic() - started < .6:
            guard.evaluate(frame(), 0, -1)
            time.sleep(.005)
        gaps = [b - a for a, b in itertools.pairwise(calls)]
        assert len(calls) >= 3 and max(gaps) < .3  # back to back, not latency + a fixed idle
    finally:
        guard.close()


def test_view_reports_where_the_time_goes():
    def timed(image):
        result = sensed()
        return Sensed(depth=result.depth, analysis=result.analysis, depth_image=result.depth_image,
                      avoidance_image=result.avoidance_image, rgba=result.rgba, classes=result.classes,
                      depth_ms=120.4, segmentation_ms=340.6)

    guard = guard_for(timed)
    try:
        drive(guard)
        first = guard.view()["timings"]
        assert first["depthMs"] == 120 and first["segmentationMs"] == 341
        assert first["planMs"] >= 0 and first["cycleMs"] is None  # nothing to compare the first plan with
        pump(guard, lambda result: guard.view()["timings"]["cycleMs"] is not None)
        assert guard.view()["timings"]["cycleMs"] >= 0
    finally:
        guard.close()


def test_invalidate_while_busy_does_not_wedge_the_guard():
    gate, entered = threading.Event(), threading.Event()
    calls = []

    def sense(image):
        calls.append(1)
        if len(calls) == 1:
            entered.set()
            assert gate.wait(3)
        return sensed()

    guard = guard_for(sense)
    try:
        guard.evaluate(frame(), 0, -1)
        assert entered.wait(2)
        guard.invalidate()  # e.g. the camera moved: the in-flight result belongs to the old view
        gate.set()
        assert pump(guard, lambda result: result.state == "route").state == "route"
    finally:
        gate.set()
        guard.close()
