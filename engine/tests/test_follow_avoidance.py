from __future__ import annotations

import threading

import numpy as np
import pytest

from gamepilot.core.frame import Frame
from gamepilot.nav.follow_avoidance import DepthRouteGuard, validate_config


def analysis(decision="forward"):
    sector = {"distance": 80, "validRatio": 1, "blockedRatio": 0}
    return {"decision": decision, "left": dict(sector), "center": dict(sector), "right": dict(sector)}


def frame(ts=100):
    return Frame(np.zeros((12, 16, 3), np.uint8), (16, 12), ts=ts)


class Estimator:
    def __init__(self, result=None):
        self.entered = threading.Event()
        self.release = threading.Event()
        self.calls = []
        self.result = result or analysis()

    def __call__(self, image, **kwargs):
        self.calls.append((image, kwargs))
        self.entered.set()
        assert self.release.wait(2)
        return {"avoidance": self.result}


def settle(guard):
    # Condition wait avoids sleeps and synchronizes publication, not just inference.
    with guard._condition:
        assert guard._condition.wait_for(lambda: guard._latest is not None or guard._error is not None, timeout=2)


def test_camera_change_invalidates_ready_depth_until_a_new_view_is_inferred():
    estimate = Estimator()
    guard = DepthRouteGuard({}, estimator=estimate, clock=lambda: 100)
    try:
        guard.evaluate(frame(), 0, -1)
        assert estimate.entered.wait(2)
        estimate.release.set()
        settle(guard)
        assert guard.evaluate(frame(), 0, -1).state == 'route'
        guard.invalidate()
        assert guard.evaluate(frame(), 0, -1).state == 'awaiting_depth'
        assert guard._latest is None
    finally:
        estimate.release.set()
        guard.close()


def test_old_view_inflight_result_cannot_replace_new_view_after_invalidation():
    first_entered, first_release = threading.Event(), threading.Event()
    second_entered, second_release = threading.Event(), threading.Event()
    calls = []

    def estimate(*args, **kwargs):
        calls.append(1)
        if len(calls) == 1:
            first_entered.set()
            assert first_release.wait(2)
            return {'avoidance': analysis('lateral_left')}
        second_entered.set()
        assert second_release.wait(2)
        return {'avoidance': analysis('forward')}

    guard = DepthRouteGuard({}, estimator=estimate, clock=lambda: 100.2)
    try:
        guard.evaluate(frame(100), 0, -1)
        assert first_entered.wait(2)
        guard.invalidate()
        guard.evaluate(frame(100.1), 0, -1)
        first_release.set()
        assert second_entered.wait(2)
        # First completion has run before the second estimator starts.
        assert guard._latest is None
        assert guard.evaluate(frame(100.1), 0, -1).state == 'awaiting_depth'
        second_release.set()
        settle(guard)
        assert guard.evaluate(frame(100.1), 0, -1).state == 'route'
    finally:
        first_release.set()
        second_release.set()
        guard.close()


def test_config_validation():
    assert validate_config({})["backend"] == "cpu"
    for value in (None, {"backend": "cuda"}, {"unexpected": 1}, {"config": {"maskLeft": .9}}):
        with pytest.raises(ValueError):
            validate_config(value)


def test_async_first_result_and_exact_estimator_contract():
    estimate = Estimator()
    guard = DepthRouteGuard({"backend": "gpu"}, estimator=estimate, clock=lambda: 100)
    try:
        assert guard.evaluate(frame(), .3, -.4).state == "awaiting_depth"
        assert estimate.entered.wait(2)
        estimate.release.set()
        settle(guard)
        result = guard.evaluate(frame(), .3, -.4)
        assert (result.dx, result.dy, result.state) == (.3, -.4, "route")
        _, kwargs = estimate.calls[0]
        assert kwargs["backend"] == "gpu"
        assert kwargs["input_size"] == 280 and kwargs["max_width"] == 256
        assert kwargs["output_format"] == "png"
    finally:
        estimate.release.set()
        guard.close()


def test_stale_inference_never_moves_and_pending_is_latest_only():
    now = [100.0]
    estimate = Estimator()
    guard = DepthRouteGuard({}, estimator=estimate, clock=lambda: now[0])
    try:
        guard.evaluate(frame(), 0, -1)
        assert estimate.entered.wait(2)
        for ts in (100.1, 100.2, 100.3):
            now[0] = ts
            guard.evaluate(frame(ts), 0, -1)
        with guard._condition:
            assert guard._pending.ts == 100.3
        now[0] = 102
        estimate.release.set()
        settle(guard)
        assert guard.evaluate(frame(102), 0, -1).state == "stale_depth"
    finally:
        guard.close()


@pytest.mark.parametrize("decision,dx,dy,state", [
    ("left", -.5, -.5, "avoiding"), ("right", .5, -.5, "avoiding"),
    ("lateral_left", -2 ** -.5, 0, "avoiding"),
    ("lateral_right", 2 ** -.5, 0, "avoiding"), ("stop", 0, 0, "blocked"),
])
def test_forward_arbitration_preserves_magnitude(decision, dx, dy, state):
    guard = DepthRouteGuard({}, clock=lambda: 100)
    try:
        result = guard._arbitrate(0, -(2 ** -.5), analysis(decision))
        assert result.dx == pytest.approx(dx)
        assert result.dy == pytest.approx(dy)
        assert result.state == state
    finally:
        guard.close()


def test_reverse_unseen_and_lateral_requires_known_clear_sector():
    guard = DepthRouteGuard({})
    try:
        a = analysis("left")
        assert guard._arbitrate(0, 1, a).state == "rear_unobserved"
        assert guard._arbitrate(-1, 0, a).dx == -1
        a["left"]["validRatio"] = 0
        assert guard._arbitrate(-1, 0, a).dx == 0
        assert guard._arbitrate(0, -1, a).dx == 0
    finally:
        guard.close()


def test_close_does_not_wait_for_estimator_or_publish_late_result():
    estimate = Estimator()
    guard = DepthRouteGuard({}, estimator=estimate, clock=lambda: 100)
    guard.evaluate(frame(), 0, -1)
    assert estimate.entered.wait(2)
    guard.close()
    estimate.release.set()
    guard._thread.join(2)
    assert not guard._thread.is_alive()
    assert guard._latest is None
    assert guard.evaluate(frame(), 0, -1).state == "closed"


def test_estimator_error_rethrown():
    def fail(*args, **kwargs):
        raise RuntimeError("inference failed")
    guard = DepthRouteGuard({}, estimator=fail, clock=lambda: 100)
    try:
        guard.evaluate(frame(), 0, -1)
        settle(guard)
        with pytest.raises(RuntimeError, match="inference failed"):
            guard.evaluate(frame(), 0, -1)
    finally:
        guard.close()


def test_depth_busy_is_transient_and_next_frame_recovers():
    from gamepilot.core.depth_worker import DepthBusyError
    calls = []

    def estimate(*args, **kwargs):
        calls.append(1)
        if len(calls) == 1:
            raise DepthBusyError("深度推理忙，请稍后重试")
        now[0] = 100.4  # inference takes 0.3s after the frame (ts 100.1) was captured
        return {"avoidance": analysis()}

    now = [100.0]
    guard = DepthRouteGuard({}, estimator=estimate, clock=lambda: now[0])
    try:
        guard.evaluate(frame(100), 0, -1)
        with guard._condition:
            guard._condition.wait_for(lambda: len(calls) >= 1, timeout=2)
        now[0] = 100.1
        # The busy frame must not poison the guard: evaluating again must not raise.
        assert guard.evaluate(frame(100.1), 0, -1).state == "awaiting_depth"
        settle(guard)
        result = guard.evaluate(frame(100.1), 0, -1)
        assert result.state == "route"
        assert result.latency == pytest.approx(.3, abs=.01)
    finally:
        guard.close()


def test_blocked_message_names_the_real_cause():
    from gamepilot.nav.follow_avoidance import GuardResult
    from gamepilot.nav.target_avoidance_report import blocked_message, report
    waiting = GuardResult(0, 0, None, "awaiting_depth")
    assert "没有返回" in blocked_message(waiting, 10)
    stale = GuardResult(0, 0, analysis(), "stale_depth", 1.34)
    assert "1.34" in blocked_message(stale, 10) and "过期" in blocked_message(stale, 10)
    center = GuardResult(0, 0, {**analysis("stop"), "reason": "center_unobserved"}, "blocked", .2)
    assert "中路有效像素不足" in blocked_message(center, 10)
    payload = report(center)
    assert payload["decision"] == "stop" and payload["latencyMs"] == 200
    assert set(payload["sectors"]) == {"left", "center", "right"}
