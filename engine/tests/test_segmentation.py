"""Independent segmentation contract, mask geometry and worker lifecycle tests."""
from __future__ import annotations

import base64
from unittest.mock import Mock

import cv2
import numpy as np
import pytest

from gamepilot.core.segmentation import SegmentationService
from gamepilot.core.segmentation_output import color, encode_masks, validate
from gamepilot.core.segmentation_runtime import resolve_model


def image_url(width=12, height=8):
    _, data = cv2.imencode(".png", np.zeros((height, width, 3), np.uint8))
    return "data:image/png;base64," + base64.b64encode(data).decode()


def request(**kwargs):
    return {"image": image_url(), "targetId": "device:test", "mode": "yoloe", "textPrompts": [{"label": "ground", "text": "grassy ground"}], **kwargs}


def test_mask_has_exact_geometry_alpha_and_stable_color():
    ids = np.full((8, 12), -1, np.int16)
    ids[2:4, 3:9] = 0
    ids[4:7, 8:10] = 1
    result = encode_masks(ids, ["ground", "obstacle"])
    raw = base64.b64decode(result["maskImage"].partition(",")[2])
    decoded = cv2.imdecode(np.frombuffer(raw, np.uint8), cv2.IMREAD_UNCHANGED)
    assert decoded.shape == (8, 12, 4)
    assert decoded[2, 3].tolist() == [40, 220, 40, 255]
    assert decoded[4, 8].tolist() == [40, 40, 230, 255]
    assert decoded[0, 0].tolist() == [0, 0, 0, 0]
    assert result["classes"][0]["pixels"] == 12
    assert color("tree") == color("tree")


def test_no_hit_is_transparent_valid_result():
    result = encode_masks(np.full((3, 5), -1), ["ground"])
    assert result["empty"] is True
    raw = base64.b64decode(result["maskImage"].partition(",")[2])
    decoded = cv2.imdecode(np.frombuffer(raw, np.uint8), cv2.IMREAD_UNCHANGED)
    assert decoded.shape == (3, 5, 4)
    assert not decoded.any()
    assert result["classes"][0]["pixels"] == 0


@pytest.mark.parametrize("changes", [{"conf": float("nan")}, {"conf": True}, {"mode": "detect"}, {"targetId": ""}, {"image": "invalid"}, {"examples": [{"label": "tree", "rect": [0, 0, 2, 1]}]}, {"mode": "semantic"}])
def test_invalid_request(changes):
    with pytest.raises(ValueError):
        validate(request(**changes))


def test_yoloe_no_detections_is_not_a_model_failure(monkeypatch):
    import json
    import sys
    from types import SimpleNamespace

    from gamepilot.core.segmentation_models import Segmenter

    monkeypatch.setitem(sys.modules, "torch", Mock())
    segmenter = Segmenter({})
    payload = {"textPrompts": [], "examples": [], "conf": .25}
    segmenter.prompt_key = json.dumps([[], []], sort_keys=True)
    predictor = Mock(return_value=[SimpleNamespace(boxes=[], masks=None)])
    segmenter.model = SimpleNamespace(_model=SimpleNamespace(predict=predictor), names=["ground"])
    ids, labels = segmenter._yoloe(np.zeros((8, 12, 3), np.uint8), payload)
    assert ids.shape == (8, 12)
    assert (ids == -1).all()
    assert labels == ["ground"]


@pytest.mark.parametrize("rect", [[0, 0, 2, 1], [0, 0, 0, .2], [0, float("nan"), .2, .2]])
def test_invalid_exclusion(rect):
    with pytest.raises(ValueError, match="屏蔽区域"):
        validate(request(exclusions=[rect]))


def test_exclusions_clear_real_output_pixels(monkeypatch, tmp_path):
    from gamepilot.core.segmentation_models import Segmenter

    segmenter = Segmenter({})
    segmenter.key = ("semantic", str(tmp_path))
    monkeypatch.setattr("gamepilot.core.segmentation_runtime.resolve_model", lambda *args: tmp_path)
    monkeypatch.setattr(segmenter, "_semantic", lambda *args: (np.zeros((8, 12), np.int16), ["ground"]))
    result = segmenter.estimate({"image": image_url(), "targetId": "test", "mode": "semantic", "conf": .25, "exclusions": [[0, 0, .5, 1]]})
    decoded = cv2.imdecode(np.frombuffer(base64.b64decode(result["maskImage"].split(",")[1]), np.uint8), cv2.IMREAD_UNCHANGED)
    assert not decoded[:, :6, 3].any()
    assert (decoded[:, 6:, 3] == 255).all()
    assert result["classes"][0]["pixels"] == 48


def test_valid_exclusions_survive_request():
    assert validate(request(exclusions=[[.1, .2, .3, .4]]))["exclusions"] == [[.1, .2, .3, .4]]


def test_examples_default_to_current_frame():
    value = validate(request(textPrompts=[], examples=[{"rect": [0, .1, .4, .5], "label": "obstacle"}]))
    assert value["examples"][0]["image"] == value["image"]


def test_semantic_uses_fixed_classes():
    value = validate(request(mode="semantic", textPrompts=[]))
    assert value["mode"] == "semantic"


def test_model_resolution_does_not_download(tmp_path):
    assets = {"semanticModel": str(tmp_path / "local"), "yoloModelDir": str(tmp_path)}
    assert resolve_model("semantic", None, assets) == tmp_path / "local"
    assert resolve_model("yoloe", "custom.pt", assets) == tmp_path / "custom.pt"


def test_service_never_uses_frozen_worker(monkeypatch):
    service = SegmentationService()
    service.process = Mock()
    service.process.poll.return_value = None
    service.capabilities = {"yoloe": True, "text": True}
    service._exchange = Mock(return_value={"type": "error", "error": "no masks"})
    with pytest.raises(RuntimeError, match="no masks"):
        service.estimate(request())
    assert service._exchange.call_args.args[0]["mode"] == "yoloe"
    service.release()
    service.process = None


def test_busy_status_and_estimate_are_bounded():
    service = SegmentationService()
    service.lock.acquire()
    try:
        assert service.status()["runtime"]["state"] == "busy"
        with pytest.raises(RuntimeError, match="忙"):
            service.estimate(request())
    finally:
        service.lock.release()


def test_status_reports_missing_runtime(monkeypatch):
    service = SegmentationService()
    monkeypatch.setattr("gamepilot.core.segmentation.python_candidates", lambda: [])
    result = service.status()
    assert not result["available"]
    assert result["runtime"]["state"] == "unavailable"
    assert "Python" in result["runtime"]["reason"]


def test_rpc_contract_registration():
    from gamepilot.rpc.segmentation import register
    methods = {}
    server = Mock()
    server.method.side_effect = lambda name: lambda handler: methods.setdefault(name, handler)
    register(server)
    assert set(methods) == {"segmentation.status", "segmentation.estimate", "segmentation.release"}
