"""Read-only role-excluding obstacle analysis and optional preview wire contract."""
from __future__ import annotations

import io
import json
from unittest.mock import Mock

import numpy as np
import pytest

from gamepilot.core import depth_avoidance as avoidance
from gamepilot.core import depth_estimate, depth_worker
from gamepilot.rpc.stdio import RpcServer


def test_defaults_are_copied_and_partial_config():
    config = avoidance.validate_config({"nearThreshold": 40})
    assert config["nearThreshold"] == 40
    assert config["maskLeft"] == 0.38
    config["maskLeft"] = 0
    assert avoidance.validate_config({})["maskLeft"] == 0.38


@pytest.mark.parametrize("config", [None, [], True, 2, {"unknown": 1}, {"roiTop": 0.9}, {"maskLeft": 0.9},
                                   {"maskTop": 1}, {"obstacleRatio": 0}, {"minValidRatio": 0}])
def test_invalid_configs(config):
    with pytest.raises(ValueError, match="avoidance"):
        avoidance.validate_config(config)


@pytest.mark.parametrize("key", avoidance.DEFAULT_CONFIG)
@pytest.mark.parametrize("value", [True, "0.5", None, float("inf"), float("nan"), -0.1, 101])
def test_all_fields_reject_invalid_numbers(key, value):
    with pytest.raises(ValueError, match="avoidance"):
        avoidance.validate_config({key: value})


def test_default_mask_excludes_near_character_not_as_clear_space():
    depth = np.zeros((100, 120), np.float32)
    depth[35:, 46:74] = 1
    result = avoidance.analyze(depth, {})
    assert result["decision"] == "forward"
    assert result["center"]["distance"] == 100
    assert result["center"]["blockedRatio"] == 0
    assert 0.2 < result["center"]["validRatio"] < 0.5


@pytest.mark.parametrize("enabled", [True, False])
def test_mask_enabled_preserves_boolean_and_legacy_defaults(enabled):
    assert "maskEnabled" not in avoidance.DEFAULT_CONFIG
    assert avoidance.validate_config({}) == avoidance.DEFAULT_CONFIG
    assert avoidance.validate_config({"maskEnabled": enabled})["maskEnabled"] is enabled


@pytest.mark.parametrize("value", [None, 0, 1, "false", [], {}])
def test_mask_enabled_rejects_non_boolean(value):
    with pytest.raises(ValueError, match="maskEnabled"):
        avoidance.validate_config({"maskEnabled": value})


@pytest.mark.parametrize("geometry", [{"maskLeft": .9}, {"maskTop": 1}, {"maskRight": float("nan")}])
def test_disabled_mask_still_validates_geometry(geometry):
    with pytest.raises(ValueError, match="avoidance"):
        avoidance.validate_config({"maskEnabled": False, **geometry})


def test_disabling_mask_restores_character_pixels_and_can_be_reenabled():
    depth = np.zeros((100, 120), np.float32)
    depth[35:, 46:74] = 1
    legacy = avoidance.analyze(depth, {})
    assert avoidance.analyze(depth, {"maskEnabled": True}) == legacy
    disabled = avoidance.analyze(depth, {"maskEnabled": False})
    assert disabled["center"]["validRatio"] == 1
    assert disabled["center"]["blockedRatio"] > .2
    assert disabled["decision"] == "lateral_left"


def test_decisions_and_side_tie_are_deterministic():
    depth = np.zeros((100, 120), np.float32)
    depth[:, 40:80] = 1
    assert avoidance.analyze(depth, {})["decision"] == "lateral_left"
    depth[:, :40] = 1
    assert avoidance.analyze(depth, {})["decision"] == "lateral_right"
    depth[:, 80:] = 1
    assert avoidance.analyze(depth, {})["decision"] == "stop"


@pytest.mark.parametrize('config', [
    {'warningThreshold': -1}, {'warningThreshold': 101},
    {'nearThreshold': 51}, {'nearThreshold': 40, 'warningThreshold': 39},
])
def test_warning_threshold_validation(config):
    with pytest.raises(ValueError, match='avoidance'):
        avoidance.validate_config(config)


def test_warning_threshold_accepts_equal_near_and_full_range():
    assert avoidance.validate_config({})['warningThreshold'] == 40
    assert avoidance.validate_config({'nearThreshold': 100, 'warningThreshold': 100})['warningThreshold'] == 100
    assert avoidance.validate_config({'nearThreshold': 0, 'warningThreshold': 0})['warningThreshold'] == 0


def test_early_warning_turns_before_center_becomes_near():
    depth = np.zeros((100, 120), np.float32)
    depth[:, 40:80] = .65  # Relative far score35: warning40, not near25.
    result = avoidance.analyze(depth, {})
    assert result['center']['distance'] == 35
    assert result['center']['blockedRatio'] == 0
    assert result['center']['warningRatio'] == 1
    assert result['decision'] == 'left'  # Diagonal early avoidance.


def test_near_center_uses_lateral_only_and_never_auto_backward():
    depth = np.zeros((100, 120), np.float32)
    depth[:, 40:80] = .8
    result = avoidance.analyze(depth, {})
    assert result['decision'] == 'lateral_left'
    assert result['reason'] == 'avoid_lateral_left'
    depth[:, :40] = .65
    assert avoidance.analyze(depth, {})['decision'] == 'lateral_right'
    depth[:, 80:] = .65
    assert avoidance.analyze(depth, {})['decision'] == 'stop'


def test_side_warning_keeps_diagonal_while_center_clear():
    depth = np.zeros((100, 120), np.float32)
    depth[:, :40] = .65
    result = avoidance.analyze(depth, {})
    assert result['left']['blockedRatio'] == 0
    assert result['left']['warningRatio'] == 1
    assert result['decision'] == 'right'


def test_side_wall_cannot_be_ignored_when_masked_center_looks_clear():
    depth = np.zeros((100, 120), np.float32)
    depth[:, :40] = 1
    result = avoidance.analyze(depth, {})
    assert result['center']['blockedRatio'] == 0
    assert result['left']['blockedRatio'] == 1
    assert result['decision'] == 'right'
    depth[:, 80:] = 1
    assert avoidance.analyze(depth, {})['decision'] == 'stop'


def test_clearer_side_prefers_less_blocked_then_greater_distance():
    depth = np.full((100, 120), 0.2, np.float32)
    depth[:, 40:80] = 1
    depth[:, 80:] = 0.1
    assert avoidance.analyze(depth, {})["decision"] == "lateral_right"


@pytest.mark.parametrize("value", [float("nan"), float("inf"), -1, 2])
def test_unknown_center_stops_even_when_sides_clear(value):
    depth = np.zeros((100, 120), np.float32)
    depth[:, 40:80] = value
    result = avoidance.analyze(depth, {})
    assert result["decision"] == "stop"
    assert result["center"] == {"distance": None, "blockedRatio": None, "warningRatio": None, "validRatio": 0}
    json.dumps(result, allow_nan=False)


def test_masked_center_is_unknown_not_safe():
    result = avoidance.analyze(np.zeros((100, 120)), {"maskLeft": 1 / 3, "maskRight": 2 / 3})
    assert result["center"]["validRatio"] == 0
    assert result["decision"] == "stop"


def test_roi_ignores_outside_and_top_corners():
    depth = np.zeros((100, 120), np.float32)
    depth[:35] = 1
    depth[80:] = 1
    depth[35:45, :20] = 1
    assert avoidance.analyze(depth, {})["decision"] == "forward"


def test_distance_is_twentieth_percentile_far_score_and_boundary_is_blocked():
    depth = np.full((100, 120), 0.5)
    result = avoidance.analyze(depth, {"nearThreshold": 50, "warningThreshold": 50})
    assert result["left"]["distance"] == 50
    assert result["left"]["blockedRatio"] == 1
    assert result["decision"] == "stop"


@pytest.mark.parametrize("depth", [[], np.zeros((0, 2)), np.zeros((2, 2, 1)), np.array([["a"]]), np.ones((2, 2), bool)])
def test_invalid_depth(depth):
    with pytest.raises(ValueError, match="depth"):
        avoidance.analyze(depth, {})


def test_tiny_roi_unknown_safely():
    assert avoidance.analyze(np.zeros((1, 1)), {})["decision"] == "stop"


def test_invalid_config_fails_before_image_or_worker(monkeypatch):
    start = Mock()
    monkeypatch.setattr(depth_worker.DepthWorker, "_start", start)
    for estimate in (depth_estimate.estimate, depth_worker.estimate_isolated, depth_worker.DepthWorker().estimate):
        with pytest.raises(ValueError, match="avoidance"):
            estimate("bad", avoidance={"nearThreshold": float("nan")})
    start.assert_not_called()


@pytest.mark.parametrize("config", [{}, {"maskEnabled": False}, {"maskEnabled": True}])
def test_optional_rpc_validation_and_propagation(monkeypatch, config):
    estimate = Mock(return_value={"avoidance": {"decision": "stop"}})
    monkeypatch.setattr(depth_worker, "estimate_isolated", estimate)
    output = io.StringIO()
    server = RpcServer(io.StringIO(), output)
    server.handle_line(json.dumps({"jsonrpc": "2.0", "id": 1, "method": "depth.estimate", "params": {
        "image": "input", "outputFormat": "png", "avoidance": config}}))
    assert json.loads(output.getvalue())["result"]["avoidance"]["decision"] == "stop"
    assert estimate.call_args.kwargs["avoidance"] == avoidance.validate_config(config)
    estimate.reset_mock()
    server.handle_line(json.dumps({"jsonrpc": "2.0", "id": 2, "method": "depth.estimate", "params": {
        "image": "input", "avoidance": {"roiTop": 1}}}))
    estimate.assert_not_called()


def test_worker_wire_and_wrapper(monkeypatch):
    process = Mock()
    process.poll.return_value = None
    process.stdin = io.StringIO()
    process.stdout = io.StringIO('{"id":1,"result":{"avoidance":{"decision":"forward"}}}\n')
    monkeypatch.setattr(depth_worker.subprocess, "Popen", Mock(return_value=process))
    worker = depth_worker.DepthWorker()
    try:
        assert worker.estimate("input", output_format="png", avoidance={})["avoidance"]["decision"] == "forward"
        assert json.loads(process.stdin.getvalue())["avoidance"] == avoidance.DEFAULT_CONFIG
    finally:
        worker.close()
    estimate = Mock(return_value={})
    monkeypatch.setattr(depth_worker._worker, "estimate", estimate)
    depth_worker.estimate_isolated("input", output_format="png", avoidance={})
    assert estimate.call_args.kwargs["avoidance"] == avoidance.DEFAULT_CONFIG
