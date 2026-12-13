"""Perception RPC snapshots remain tied to the loaded profile revision."""
from __future__ import annotations

import base64
from types import SimpleNamespace

import cv2
import numpy as np
import pytest

from gamepilot.nav import perception_model, perception_store, store
from gamepilot.rpc import nav_perception


class Server:
    def __init__(self):
        self.methods = {}

    def method(self, name):
        def register(handler):
            self.methods[name] = handler
            return handler
        return register


@pytest.fixture
def rpc(monkeypatch, tmp_path):
    monkeypatch.setenv("GAMEPILOT_CONFIG_DIR", str(tmp_path))
    map_id = store.create_from_image("地图", np.zeros((32, 32, 3), np.uint8)).id
    frame = np.arange(48 * 64 * 3, dtype=np.uint8).reshape(48, 64, 3)
    manager = SimpleNamespace(get=lambda device_id: SimpleNamespace(last_frame=frame))
    server = Server()
    nav_perception.register(server, manager)
    return server.methods, map_id, frame


def png(image):
    ok, data = cv2.imencode(".png", image)
    assert ok
    return "data:image/png;base64," + base64.b64encode(data).decode()


def test_load_save_clear_errors(rpc):
    methods, map_id, _ = rpc
    profile = methods["nav.perception.load"]({"id": map_id})["profile"]
    saved = methods["nav.perception.save"]({"id": map_id, "expectedRevision": 0, "profile": profile})
    assert saved["profile"]["revision"] == 1
    with pytest.raises(ValueError, match="expectedRevision conflict"):
        methods["nav.perception.save"]({"id": map_id, "expectedRevision": 0, "profile": profile})
    with pytest.raises(ValueError, match="expectedRevision"):
        methods["nav.perception.save"]({"id": map_id, "profile": profile})


def test_image_already_cropped_and_unconfigured(rpc):
    methods, map_id, frame = rpc
    profile = perception_model.empty_profile(map_id)
    profile["roi"] = [.7, .7, .1, .1]
    perception_store.save_profile(map_id, 0, profile)
    snapshot = frame[:20, :30].copy()
    result = methods["nav.perception.observe"]({"id": map_id, "image": png(snapshot)})
    assert result["status"] == "unconfigured"
    assert result["targetId"] is None
    assert result["method"] == "raw_template"
    assert "filteredImage" not in result
    assert result["mapId"] == map_id and result["profileRevision"] == 1
    assert (result["width"], result["height"]) == (30, 20)
    np.testing.assert_array_equal(perception_model.decode_png(result["image"]), snapshot)


def test_device_profile_roi_and_revision_snapshot(rpc, monkeypatch):
    methods, map_id, frame = rpc
    profile = perception_model.empty_profile(map_id)
    profile["roi"] = [.25, .1, .5, .6]
    saved = perception_store.save_profile(map_id, 0, profile)
    def observe(image, loaded):
        np.testing.assert_array_equal(image, frame[5:34, 16:48])
        assert loaded["revision"] == 1
        perception_store.save_profile(map_id, 1, saved)
        return {"status": "not_found", "candidates": []}
    monkeypatch.setattr(nav_perception.perception_matcher, "analyze", observe)
    result = methods["nav.perception.observe"]({"id": map_id, "deviceId": "device"})
    assert result["profileRevision"] == 1
    assert perception_store.load_profile(map_id)["revision"] == 2
    assert (result["width"], result["height"]) == (32, 29)


def test_actual_matcher_to_rpc_preserves_annotated_direction(rpc):
    methods, map_id, _ = rpc
    source = np.full((41, 49, 3), 30, np.uint8)
    cv2.fillPoly(source, [np.array([[24, 6], [35, 19], [29, 19], [29, 33], [19, 33], [19, 19], [13, 19]])], (20, 220, 240))
    profile = perception_model.empty_profile(map_id)
    profile["activeTargetId"] = "player"
    profile["targets"] = [{"id": "player", "name": "玩家", "samples": [{
        "id": "source", "image": png(source), "width": 49, "height": 41,
        "polygon": [[10 / 48, 3 / 40], [38 / 48, 3 / 40], [38 / 48, 36 / 40], [10 / 48, 36 / 40]],
        "center": [24 / 48, 20 / 40], "tip": [24 / 48, 2 / 40]}]}]
    methods["nav.perception.save"]({"id": map_id, "expectedRevision": 0, "profile": profile})
    scene = source.copy()
    result = methods["nav.perception.observe"]({"id": map_id, "image": png(scene)})
    assert result["status"] == "matched"
    selected = result["selected"]
    np.testing.assert_allclose(np.array(selected["center"]) * [49, 41], [24, 20], atol=2)
    np.testing.assert_allclose(np.array(selected["tip"]) * [49, 41], [24, 2], atol=2)
    assert min(selected["angle"], 360 - selected["angle"]) < 6


def test_unusable_reference_is_rejected_before_save(rpc):
    methods, map_id, _ = rpc
    source = np.full((41, 49, 3), 30, np.uint8)
    profile = perception_model.empty_profile(map_id)
    profile["activeTargetId"] = "arrow"
    profile["targets"] = [{"id": "arrow", "name": "箭头", "samples": [{
        "id": "ref", "image": png(source), "width": 49, "height": 41,
        "polygon": [[.1, .1], [.9, .1], [.9, .9], [.1, .9]],
        "center": [.5, .5], "tip": [.5, .2]}]}]
    with pytest.raises(ValueError, match=r"参考箭头|reference"):
        methods["nav.perception.save"]({"id": map_id, "expectedRevision": 0, "profile": profile})
    assert perception_store.load_profile(map_id)["revision"] == 0


def test_pixel_geometry_is_normalized_exactly_once_at_rpc_boundary(rpc, monkeypatch):
    methods, map_id, frame = rpc
    candidate = {"sampleId": "sample", "score": .96, "center": [12., 8.],
                 "tip": [6., 2.], "angle": 315., "bbox": [4., 1., 14., 12.]}
    monkeypatch.setattr(nav_perception.perception_matcher, "analyze",
                        lambda *_: {"status": "matched", "candidates": [candidate], "selected": candidate})
    result = methods["nav.perception.observe"]({"id": map_id, "image": png(frame[:20, :30])})
    selected = result["selected"]
    np.testing.assert_allclose(selected["center"], [.4, .4])
    np.testing.assert_allclose(selected["tip"], [.2, .1])
    np.testing.assert_allclose(selected["bbox"], [4 / 30, 1 / 20, 14 / 30, 12 / 20])
    np.testing.assert_allclose(np.array(selected["tip"]) * [30, 20], candidate["tip"])
    assert selected == result["candidates"][0]
    assert selected["angle"] == 315.
    assert candidate["center"] == [12., 8.]  # no mutation of matcher output


def test_filtered_preview_uses_exact_analysis_mask_and_removes_private_array(rpc, monkeypatch):
    methods, map_id, frame = rpc
    image = frame[:20, :30].copy()
    mask = np.zeros((20, 30), np.uint8)
    mask[4:10, 8:15] = 255
    monkeypatch.setattr(nav_perception.perception_matcher, "analyze", lambda *_: {
        "status": "not_found", "candidates": [], "reason": "shape_mismatch", "_mask": mask})
    result = methods["nav.perception.observe"]({"id": map_id, "image": png(image)})
    expected = np.zeros_like(image)
    expected[mask != 0] = image[mask != 0]
    np.testing.assert_array_equal(perception_model.decode_png(result["filteredImage"]), expected)
    np.testing.assert_array_equal(perception_model.decode_png(result["image"]), image)
    assert result["reason"] == "shape_mismatch"
    assert "_mask" not in result


def test_device_cropped_pixel_budget_is_checked(rpc, monkeypatch):
    methods, map_id, _ = rpc
    profile = perception_model.empty_profile(map_id)
    profile["roi"] = [0, 0, 1, 1]
    perception_store.save_profile(map_id, 0, profile)
    monkeypatch.setattr(perception_model, "MAX_IMAGE_PIXELS", 100)
    with pytest.raises(ValueError, match="pixel budget"):
        methods["nav.perception.observe"]({"id": map_id, "deviceId": "device"})


def test_device_missing_roi_and_outside_frame(rpc):
    methods, map_id, _ = rpc
    with pytest.raises(ValueError, match=r"profile\.roi"):
        methods["nav.perception.observe"]({"id": map_id, "deviceId": "device"})
    profile = perception_model.empty_profile(map_id)
    profile["roi"] = [.9, .8, .2, .1]
    with pytest.raises(ValueError, match="roi"):
        perception_store.save_profile(map_id, 0, profile)
    with pytest.raises(ValueError, match="PNG"):
        methods["nav.perception.observe"]({"id": map_id, "image": "data:image/jpeg;base64,AAA"})
