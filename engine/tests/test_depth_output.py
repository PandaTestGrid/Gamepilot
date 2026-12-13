"""Compact preview depth format and its isolated RPC transport."""
from __future__ import annotations

import base64
import io
import json
from types import SimpleNamespace
from unittest.mock import Mock

import cv2
import numpy as np
import pytest

from gamepilot.core import depth_estimate, depth_worker
from gamepilot.rpc.stdio import RpcServer


@pytest.fixture
def fake_depth(tmp_path, monkeypatch):
    monkeypatch.setenv(depth_estimate.MODEL_DIR_ENV, str(tmp_path))
    (tmp_path / "test.onnx").write_bytes(b"fake")
    session = Mock()
    session.get_inputs.return_value = [SimpleNamespace(name="input", shape=[1, 3, 32, 64])]
    session.run.return_value = [np.tile(np.linspace(0, 1, 64, dtype=np.float32), (32, 1))]
    monkeypatch.setattr(depth_estimate, "_session_for", lambda *args: session)
    ok, image = cv2.imencode(".png", np.zeros((32, 64, 3), np.uint8))
    assert ok
    return "data:image/png;base64," + base64.b64encode(image).decode()


def test_png_grayscale_normalization_and_compact_payload(fake_depth):
    result = depth_estimate.estimate(fake_depth, output_format="png")
    assert "depth" not in result
    assert result["image"].startswith("data:image/png;base64,")
    decoded = cv2.imdecode(np.frombuffer(base64.b64decode(result["image"].split(",")[1]), np.uint8), cv2.IMREAD_UNCHANGED)
    assert decoded.shape == (32, 64) and decoded.dtype == np.uint8
    assert decoded.min() == 0 and decoded.max() == 255
    assert np.all(decoded[:, 0] == 0) and np.all(decoded[:, -1] == 255)
    floats = depth_estimate.estimate(fake_depth)
    assert "image" not in floats and "depth" in floats
    for name in ("width", "height", "model", "backend", "provider", "imageWidth", "imageHeight"):
        assert result[name] == floats[name]
    assert len(json.dumps(result)) < len(json.dumps(floats)) / 4


def test_avoidance_is_opt_in_and_png_only(fake_depth):
    plain = depth_estimate.estimate(fake_depth, output_format="png")
    assert "avoidance" not in plain
    analyzed = depth_estimate.estimate(fake_depth, output_format="png", avoidance={})
    assert set(analyzed["avoidance"]) == {"left", "center", "right", "decision", "reason"}
    assert "warningRatio" in analyzed["avoidance"]["center"]
    assert analyzed["avoidance"]["left"]["distance"] > analyzed["avoidance"]["right"]["distance"]
    assert "avoidance" not in depth_estimate.estimate(fake_depth, avoidance={})


@pytest.mark.parametrize("value", [float("nan"), 0.0, 7.0])
def test_flat_or_invalid_model_output_is_unknown_not_forward(fake_depth, monkeypatch, value):
    session = Mock()
    session.get_inputs.return_value = [SimpleNamespace(name="input", shape=[1, 3, 32, 64])]
    session.run.return_value = [np.full((32, 64), value, np.float32)]
    monkeypatch.setattr(depth_estimate, "_session_for", lambda *args: session)
    result = depth_estimate.estimate(fake_depth, output_format="png", avoidance={})
    assert result["avoidance"]["decision"] == "stop"
    assert result["avoidance"]["center"]["validRatio"] == 0


def test_png_encode_failure(fake_depth, monkeypatch):
    monkeypatch.setattr(cv2, "imencode", lambda *args: (False, None))
    with pytest.raises(RuntimeError, match="PNG"):
        depth_estimate.estimate(fake_depth, output_format="png")


@pytest.mark.parametrize("output_format", [None, True, "jpeg", [], 42])
def test_invalid_format_rejected_before_model_or_worker(output_format, monkeypatch):
    with pytest.raises(ValueError, match="outputFormat"):
        depth_estimate.estimate("invalid-image", output_format=output_format)
    start = Mock()
    monkeypatch.setattr(depth_worker.DepthWorker, "_start", start)
    with pytest.raises(ValueError, match="outputFormat"):
        depth_worker.DepthWorker().estimate("invalid-image", output_format=output_format)
    with pytest.raises(ValueError, match="outputFormat"):
        depth_worker.estimate_isolated("invalid-image", output_format=output_format)
    start.assert_not_called()


@pytest.mark.parametrize("output_format", ["png", "float32", "invalid", None])
def test_rpc_output_format_validation_and_routing(output_format, monkeypatch):
    estimate = Mock(return_value={"image": "png"})
    monkeypatch.setattr(depth_worker, "estimate_isolated", estimate)
    output = io.StringIO()
    server = RpcServer(io.StringIO(), output)
    server.handle_line(json.dumps({"jsonrpc": "2.0", "id": 1, "method": "depth.estimate", "params": {"image": "input", "outputFormat": output_format}}))
    reply = json.loads(output.getvalue())
    if output_format not in ("png", "float32"):
        assert "error" in reply
        estimate.assert_not_called()
    else:
        expected = {"model": None, "max_width": 320, "input_size": None}
        if output_format == "png":
            expected["output_format"] = "png"
        estimate.assert_called_once_with("input", **expected)
        assert reply["result"] == {"image": "png"}


def test_worker_png_wire_and_wrapper(monkeypatch):
    process = Mock()
    process.poll.return_value = None
    process.stdin = io.StringIO()
    process.stdout = io.StringIO('{"id":1,"result":{"image":"png"}}\n')
    monkeypatch.setattr(depth_worker.subprocess, "Popen", Mock(return_value=process))
    worker = depth_worker.DepthWorker()
    try:
        assert worker.estimate("input", output_format="png") == {"image": "png"}
        assert json.loads(process.stdin.getvalue())["output_format"] == "png"
    finally:
        worker.close()
    estimate = Mock(return_value={})
    monkeypatch.setattr(depth_worker._worker, "estimate", estimate)
    depth_worker.estimate_isolated("input", output_format="png")
    estimate.assert_called_once_with("input", model=None, max_width=320, input_size=None, output_format="png")


def test_both_format_returns_raw_depth_and_the_same_png_analysis(fake_depth):
    png = depth_estimate.estimate(fake_depth, output_format="png", avoidance={})
    both = depth_estimate.estimate(fake_depth, output_format="both", avoidance={})
    # Raw depth for planning, plus everything the preview/avoidance needs, in one inference.
    assert {"depth", "image", "avoidance", "avoidanceImage", "regions"} <= set(both)
    assert both["avoidance"] == png["avoidance"]
    assert both["avoidanceImage"] == png["avoidanceImage"]
    assert both["image"] == png["image"]
    assert depth_estimate.estimate(fake_depth)["depth"] == both["depth"]
    assert "image" not in depth_estimate.estimate(fake_depth)


def test_both_format_without_avoidance_has_no_analysis(fake_depth):
    both = depth_estimate.estimate(fake_depth, output_format="both")
    assert "depth" in both and "image" in both
    assert "avoidance" not in both and "avoidanceImage" not in both
