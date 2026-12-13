"""Exact avoidance pixel classification and lossless PNG response contract."""
from __future__ import annotations

import base64
from types import SimpleNamespace
from unittest.mock import Mock

import cv2
import numpy as np
import pytest

from gamepilot.core import depth_avoidance, depth_estimate

pytest_plugins = ["tests.test_depth_output"]


def decode(url):
    assert url.startswith("data:image/png;base64,")
    raw = base64.b64decode(url.partition(",")[2], validate=True)
    assert raw.startswith(b"\x89PNG\r\n\x1a\n")
    return cv2.imdecode(np.frombuffer(raw, np.uint8), cv2.IMREAD_UNCHANGED)


def test_shared_classification_matches_sector_ratios_and_geometry():
    depth = np.tile(np.array([0, 0.25, 0.5, 0.75, 1, np.nan, np.inf, -1, 2]), (12, 4))
    config = {"roiTop": 0.125, "roiBottom": 0.875, "maskLeft": 0.4,
              "maskRight": 0.6, "maskTop": 0.5, "maskBottom": 0.75,
              "nearThreshold": 25, "warningThreshold": 50}
    summary, image = depth_avoidance.analyze_with_image(depth, config)
    assert summary == depth_avoidance.analyze(depth, config)
    assert image.shape == (12, 36, 4)
    x = (np.arange(36)[None, :] + 0.5) / 36
    y = (np.arange(12)[:, None] + 0.5) / 12
    progress = (y - 0.125) / 0.75
    roi = ((y >= 0.125) & (y < 0.875)
           & (x >= 0.25 * (1 - progress)) & (x < 1 - 0.25 * (1 - progress)))
    role = (x >= 0.4) & (x < 0.6) & (y >= 0.5) & (y < 0.75)
    valid = np.isfinite(depth) & (depth >= 0) & (depth <= 1) & ~role
    near = np.all(image == (0, 0, 255, 255), axis=2)
    warning = np.all(image == (0, 191, 255, 255), axis=2)
    np.testing.assert_array_equal(near, roi & valid & (depth >= 0.75))
    np.testing.assert_array_equal(warning, roi & valid & (depth >= 0.5) & (depth < 0.75))
    np.testing.assert_array_equal(image[~(near | warning)], 0)
    for index, name in enumerate(("left", "center", "right")):
        sector = roi & (x >= index / 3) & (x < (index + 1) / 3)
        count = np.count_nonzero(sector & valid)
        assert summary[name]["blockedRatio"] == np.count_nonzero(sector & near) / count
        assert summary[name]["warningRatio"] == np.count_nonzero(sector & (near | warning)) / count


def test_disabled_mask_restores_overlay_pixels_without_changing_geometry():
    depth = np.ones((100, 120), np.float32)
    _, legacy = depth_avoidance.analyze_with_image(depth, {})
    summary, disabled = depth_avoidance.analyze_with_image(depth, {"maskEnabled": False})
    assert legacy[50, 60, 3] == 0
    np.testing.assert_array_equal(disabled[50, 60], (0, 0, 255, 255))
    assert disabled[0, 60, 3] == 0  # The ROI still applies.
    assert summary == depth_avoidance.analyze(depth, {"maskEnabled": False})
    _, enabled = depth_avoidance.analyze_with_image(depth, {"maskEnabled": True})
    np.testing.assert_array_equal(enabled, legacy)


def test_equal_thresholds_have_no_amber_and_sector_gates_do_not_recolor_pixels():
    depth = np.full((20, 20), 0.75)
    config = {"nearThreshold": 25, "warningThreshold": 25, "minValidRatio": 1, "obstacleRatio": 1}
    summary, image = depth_avoidance.analyze_with_image(depth, config)
    assert summary["decision"] == "stop"
    assert np.any(image[:, :, 3] == 255)
    assert not np.any(np.all(image == (0, 191, 255, 255), axis=2))


def test_png_overlay_is_unquantized_and_matches_analysis(fake_depth, monkeypatch):
    # 0.7499 quantizes close to the near boundary in the grayscale image, but
    # must remain warning-only in classification of the original float values.
    raw = np.tile(np.array([0, 0.7499, 0.75, 1], np.float32), (32, 16))
    session = Mock()
    session.get_inputs.return_value = [SimpleNamespace(name="input", shape=[1, 3, 32, 64])]
    session.run.return_value = [raw]
    monkeypatch.setattr(depth_estimate, "_session_for", lambda *args: session)
    config = {"warningThreshold": 50}
    result = depth_estimate.estimate(fake_depth, output_format="png", avoidance=config)
    summary, expected = depth_avoidance.analyze_with_image(raw, config)
    assert result["avoidance"] == summary
    actual = decode(result["avoidanceImage"])
    assert actual.shape == (result["height"], result["width"], 4)
    np.testing.assert_array_equal(actual, expected)
    assert np.any(np.all(actual == (0, 191, 255, 255), axis=2))
    assert np.any(np.all(actual == (0, 0, 255, 255), axis=2))


@pytest.mark.parametrize("value", [np.nan, 0, 7])
def test_unknown_flat_output_overlay_is_transparent(fake_depth, monkeypatch, value):
    session = Mock()
    session.get_inputs.return_value = [SimpleNamespace(name="input", shape=[1, 3, 32, 64])]
    session.run.return_value = [np.full((32, 64), value, np.float32)]
    monkeypatch.setattr(depth_estimate, "_session_for", lambda *args: session)
    result = depth_estimate.estimate(fake_depth, output_format="png", avoidance={})
    assert not np.any(decode(result["avoidanceImage"]))


def test_overlay_only_exists_with_png_and_avoidance(fake_depth):
    assert "avoidanceImage" not in depth_estimate.estimate(fake_depth, output_format="png")
    assert "avoidanceImage" not in depth_estimate.estimate(fake_depth, avoidance={})


def test_overlay_encode_failure_is_reported(fake_depth, monkeypatch):
    encode = cv2.imencode
    monkeypatch.setattr(cv2, "imencode", lambda ext, image: (False, None) if image.ndim == 3 else encode(ext, image))
    with pytest.raises(RuntimeError, match="PNG"):
        depth_estimate.estimate(fake_depth, output_format="png", avoidance={})
