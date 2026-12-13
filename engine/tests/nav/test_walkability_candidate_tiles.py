"""Whole-map classification keeps native detail and never drops trailing tiles."""
import cv2
import numpy as np

from gamepilot.nav import processing, walkability_candidate, walkability_ops


def test_whole_map_matches_native_processing_across_tile_seams(monkeypatch):
    monkeypatch.setattr(walkability_candidate, "TILE_SIDE", 16)
    rng = np.random.default_rng(42)
    image = rng.integers(0, 256, (39, 55, 3), np.uint8)
    mask = np.zeros((39, 55), np.uint8)
    locks = np.zeros_like(mask, bool)
    coverage = np.ones_like(mask, bool)
    locks[10, 10] = True
    coverage[25, 44] = False
    config = {"denoise": True, "grayscale": True, "threshold": 128}
    walkability_ops.apply(mask, locks, coverage, image, [], {"processing": config, "walkableThreshold": 128})
    native = processing.apply_processing(image, processing.normalize_processing(config))
    expected = np.where(cv2.cvtColor(native, cv2.COLOR_BGR2GRAY) >= 128, 2, 1).astype(np.uint8)
    expected[10, 10] = expected[25, 44] = 0
    np.testing.assert_array_equal(mask, expected)


def test_whole_map_can_exceed_region_budget_without_losing_right_edge(monkeypatch):
    monkeypatch.setattr(walkability_ops, "MAX_REGION_PIXELS", 100)
    mask = np.zeros((12, 15), np.uint8)
    image = np.full((12, 15, 3), 220, np.uint8)
    walkability_ops.apply(mask, np.zeros_like(mask, bool), np.ones_like(mask, bool), image, [], {"processing": {}, "walkableThreshold": 128})
    assert (mask == 2).all()
