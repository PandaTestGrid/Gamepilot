"""make_sense glue: parallel depth + segmentation, mask decoding, error propagation."""
from __future__ import annotations

import base64
import threading
import time
from concurrent.futures import ThreadPoolExecutor

import cv2
import numpy as np
import pytest

from gamepilot.core import depth_worker
from gamepilot.core.depth_worker import DepthBusyError
from gamepilot.core.segmentation import SegmentationBusyError, service
from gamepilot.core.segmentation_output import encode_masks
from gamepilot.nav.route_follow_sensors import SEGMENTATION_MAX_WIDTH, make_sense

TEMPLATE = {"mode": "semantic", "conf": .25, "textPrompts": [], "examples": []}
AVOIDANCE = {"nearThreshold": 25.0, "warningThreshold": 40.0}


def depth_reply(width=4, height=2, **patch):
    depth = np.linspace(0, 1, width * height, dtype="<f4")
    return {"width": width, "height": height, "depth": base64.b64encode(depth.tobytes()).decode("ascii"),
            "image": "data:image/png;base64,DEPTH", "avoidanceImage": "data:image/png;base64,JUDGE",
            "avoidance": {"decision": "forward", "reason": "center_clear"}, **patch}


def mask_reply():
    # class 0 = "ground" (the encoder gives it #28dc28), -1 = unknown. The real encoder decides colour and channel order.
    class_map = np.full((6, 8), -1, np.int16)
    class_map[3:, :] = 0
    return {"targetId": "route:t", "width": 8, "height": 6, **encode_masks(class_map, ["ground"])}


@pytest.fixture
def pool():
    executor = ThreadPoolExecutor(max_workers=2)
    yield executor
    executor.shutdown(wait=False)


def frame(width=160, height=90):
    return np.full((height, width, 3), 90, np.uint8)


def sense_with(pool, monkeypatch, depth, segment, backend="gpu"):
    monkeypatch.setattr(depth_worker, "estimate_isolated", depth)
    monkeypatch.setattr(service, "estimate", segment)
    return make_sense(pool, backend=backend, avoidance=AVOIDANCE, segmentation=TEMPLATE, target_id="route:t")


def test_decodes_depth_analysis_and_a_correctly_ordered_mask(pool, monkeypatch):
    sensed = sense_with(pool, monkeypatch, lambda *a, **k: depth_reply(), lambda request: mask_reply())(frame())
    assert sensed.depth.shape == (2, 4) and sensed.depth.dtype == np.float32
    assert sensed.depth[0, 0] == 0 and sensed.depth[1, 3] == pytest.approx(1)
    assert sensed.analysis == {"decision": "forward", "reason": "center_clear"}
    assert sensed.depth_image.endswith("DEPTH") and sensed.avoidance_image.endswith("JUDGE")
    # The palette the planner matches against is #28dc28: a swapped R/B would break every route.
    assert sensed.rgba.shape == (6, 8, 4)
    assert sensed.rgba[4, 2].tolist() == [40, 220, 40, 255]
    assert sensed.rgba[0, 0, 3] == 0
    assert sensed.classes[0]["label"] == "ground" and sensed.classes[0]["color"].lower() == "#28dc28"


def test_depth_request_uses_one_inference_for_planner_and_avoidance(pool, monkeypatch):
    seen = {}

    def depth(url, **kwargs):
        seen.update(kwargs, url=url)
        return depth_reply()

    sense_with(pool, monkeypatch, depth, lambda request: mask_reply(), backend="auto")(frame())
    assert seen["output_format"] == "both" and seen["backend"] == "auto"
    assert seen["input_size"] == 280 and seen["max_width"] == 256
    assert seen["avoidance"] == AVOIDANCE
    assert seen["url"].startswith("data:image/jpeg;base64,")


def test_segmentation_gets_the_users_template_and_a_downscaled_frame(pool, monkeypatch):
    seen = {}

    def segment(request):
        seen.update(request)
        return mask_reply()

    sense_with(pool, monkeypatch, lambda *a, **k: depth_reply(), segment)(frame(1280, 720))
    assert {key: seen[key] for key in TEMPLATE} == TEMPLATE
    assert seen["targetId"] == "route:t"
    sent = cv2.imdecode(np.frombuffer(base64.b64decode(seen["image"].partition(",")[2]), np.uint8), cv2.IMREAD_COLOR)
    assert sent.shape[1] == SEGMENTATION_MAX_WIDTH and sent.shape[0] == 360  # aspect preserved


def test_small_frames_are_not_upscaled(pool, monkeypatch):
    seen = {}
    sense_with(pool, monkeypatch, lambda *a, **k: depth_reply(), lambda request: seen.update(request) or mask_reply())(frame(160, 90))
    sent = cv2.imdecode(np.frombuffer(base64.b64decode(seen["image"].partition(",")[2]), np.uint8), cv2.IMREAD_COLOR)
    assert sent.shape[:2] == (90, 160)


def test_both_models_run_at_the_same_time(pool, monkeypatch):
    # Sequential calls would deadlock this rendezvous: each waits for the other to start.
    barrier = threading.Barrier(2, timeout=2)

    def depth(*a, **k):
        barrier.wait()
        return depth_reply()

    def segment(request):
        barrier.wait()
        return mask_reply()

    assert sense_with(pool, monkeypatch, depth, segment)(frame()).depth.shape == (2, 4)


@pytest.mark.parametrize(("depth_error", "mask_error", "expected"), [
    (DepthBusyError("深度推理忙"), None, DepthBusyError),
    (None, SegmentationBusyError("分割预览忙"), SegmentationBusyError),
    (RuntimeError("depth broke"), RuntimeError("segmentation broke"), RuntimeError),
])
def test_errors_keep_their_type_so_contention_stays_transient(pool, monkeypatch, depth_error, mask_error, expected):
    called = {"mask": 0}

    def depth(*a, **k):
        if depth_error:
            raise depth_error
        return depth_reply()

    def segment(request):
        called["mask"] += 1
        if mask_error:
            raise mask_error
        return mask_reply()

    with pytest.raises(expected):
        sense_with(pool, monkeypatch, depth, segment)(frame())
    # The other model was still awaited rather than abandoned mid-request.
    assert called["mask"] == 1


def test_a_depth_reply_whose_size_does_not_match_its_data_is_rejected(pool, monkeypatch):
    with pytest.raises(ValueError, match="尺寸"):
        sense_with(pool, monkeypatch, lambda *a, **k: {**depth_reply(), "width": 5}, lambda request: mask_reply())(frame())


def test_a_reply_without_an_avoidance_analysis_is_rejected(pool, monkeypatch):
    broken = depth_reply()
    del broken["avoidance"]
    with pytest.raises(ValueError, match="避障分析"):
        sense_with(pool, monkeypatch, lambda *a, **k: broken, lambda request: mask_reply())(frame())


def test_segmentation_time_is_the_models_own_compute_not_the_time_spent_queued(pool, monkeypatch):
    # The worker computed for 40 ms but the call took >= 120 ms: the rest was waiting for the single worker.
    def segment(request):
        time.sleep(.12)
        return {**mask_reply(), "ms": 40.0}

    sensed = sense_with(pool, monkeypatch, lambda *a, **k: depth_reply(), segment)(frame())
    assert sensed.segmentation_ms == pytest.approx(40.0)
    assert sensed.segmentation_wait_ms >= 70


def test_without_a_reported_compute_time_the_whole_call_counts_as_compute(pool, monkeypatch):
    sensed = sense_with(pool, monkeypatch, lambda *a, **k: depth_reply(), lambda request: mask_reply())(frame())
    assert sensed.segmentation_ms > 0 and sensed.segmentation_wait_ms == pytest.approx(0.0, abs=1.0)


def test_geometry_mode_never_calls_the_segmentation_model(pool, monkeypatch):
    def forbidden(request):
        raise AssertionError("segmentation must not run in geometry mode")

    monkeypatch.setattr(depth_worker, "estimate_isolated", lambda *a, **k: depth_reply())
    monkeypatch.setattr(service, "estimate", forbidden)
    sensed = make_sense(pool, backend="cpu", avoidance=AVOIDANCE, segmentation=None, target_id="t")(frame())
    assert sensed.rgba.shape == (2, 4, 4) and not sensed.rgba.any()    # all unknown, at depth size
    assert sensed.classes == [] and sensed.segmentation_ms == 0 and sensed.segmentation_wait_ms == 0
    assert sensed.depth.shape == (2, 4) and sensed.analysis["decision"] == "forward"


def test_geometry_mode_still_reports_depth_errors(pool, monkeypatch):
    def broken(*a, **k):
        raise DepthBusyError("深度推理忙")

    monkeypatch.setattr(depth_worker, "estimate_isolated", broken)
    with pytest.raises(DepthBusyError):
        make_sense(pool, backend="cpu", avoidance=AVOIDANCE, segmentation=None, target_id="t")(frame())
