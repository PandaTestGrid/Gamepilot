"""Canvas-wide template matching proposes positions, never accepts a match."""
from __future__ import annotations

import cv2
import numpy as np
import pytest

from gamepilot.nav import global_relocalization as relocalization
from gamepilot.nav.global_relocalization import global_template_translations
from gamepilot.nav.registration_proposals import feature_translations


def smooth_scene(height: int, width: int) -> np.ndarray:
    # Smooth low-contrast terrain: no usable ORB corners, but spatially unique.
    noise = np.random.default_rng(871).normal(0, 1, (height, width)).astype(np.float32)
    smooth = cv2.GaussianBlur(noise, (0, 0), 11)
    return cv2.normalize(smooth, None, 100, 145, cv2.NORM_MINMAX).astype(np.uint8)


def test_feature_poor_match_is_proposed_far_across_old_canvas():
    old = smooth_scene(700, 2700)
    seen = np.ones(old.shape, dtype=bool)
    position = (2381, 417)
    x, y = position
    new = old[y:y + 160, x:x + 192].copy()
    assert feature_translations(old, seen, new) == []
    assert position in global_template_translations(old, seen, new)


def test_both_repeated_regions_are_returned_without_prediction_bias():
    new = smooth_scene(100, 120)
    old = np.full((400, 1000), 20, dtype=np.uint8)
    positions = [(54, 81), (761, 227)]
    for x, y in positions:
        old[y:y + 100, x:x + 120] = new
    proposals = global_template_translations(old, np.ones(old.shape, dtype=bool), new)
    assert all(position in proposals for position in positions)
    assert len(proposals) <= 8


def test_unknown_exact_match_is_excluded_even_with_one_missing_native_pixel():
    new = smooth_scene(100, 120)
    old = np.full((400, 2800), 20, dtype=np.uint8)
    known, unknown = (271, 141), (2441, 213)
    for x, y in [known, unknown]:
        old[y:y + 100, x:x + 120] = new
    seen = np.ones(old.shape, dtype=bool)
    seen[unknown[1] + 55, unknown[0] + 65] = False
    proposals = global_template_translations(old, seen, new)
    assert known in proposals
    assert unknown not in proposals
    for x, y in proposals:
        assert seen[y:y + 100, x:x + 120].all()


def test_unknown_canvas_cannot_propose():
    new = smooth_scene(80, 90)
    assert global_template_translations(new, np.zeros_like(new, dtype=bool), new) == []


@pytest.mark.parametrize("cancel_at", [1, 8, 410])
def test_cancellation_discards_all_partial_proposals(cancel_at):
    old = smooth_scene(400, 600)
    calls = 0

    def cancelled():
        nonlocal calls
        calls += 1
        return calls >= cancel_at

    assert global_template_translations(old, np.ones(old.shape, dtype=bool), old[40:140, 80:200],
                                        cancelled=cancelled) == []
    assert calls >= cancel_at


def test_common_coarse_budget_and_native_refinement_roi(monkeypatch):
    old = smooth_scene(2100, 2300)
    position = (1753, 1637)
    x, y = position
    new = old[y:y + 180, x:x + 220].copy()
    match_template = cv2.matchTemplate
    calls = []

    def record(image, template, method):
        calls.append((image.shape, template.shape, method))
        return match_template(image, template, method)

    monkeypatch.setattr(cv2, "matchTemplate", record)
    assert position in global_template_translations(old, np.ones(old.shape, dtype=bool), new)
    shape, template_shape, method = calls[0]
    assert max(shape) <= 2048
    assert np.prod(shape) <= 4_000_000
    assert method == cv2.TM_CCOEFF_NORMED
    assert template_shape[0] / new.shape[0] == pytest.approx(shape[0] / old.shape[0], abs=.01)
    for shape, template_shape, _ in calls[1:]:
        assert all(side <= template + 128 for side, template in zip(shape, template_shape, strict=True))


def test_tiny_downsampled_template_skips_matching(monkeypatch):
    old = np.broadcast_to(np.uint8(0), (2000, 4000))

    def forbidden(*args, **kwargs):
        pytest.fail("undersized template must skip matching")

    monkeypatch.setattr(cv2, "matchTemplate", forbidden)
    assert global_template_translations(old, np.broadcast_to(True, old.shape), np.zeros((20, 20), np.uint8)) == []


def test_source_budget_checked_before_any_canvas_processing(monkeypatch):
    old = np.broadcast_to(np.uint8(0), (12000, 12000))

    def forbidden(*args, **kwargs):
        pytest.fail("oversized source must be rejected before resize")

    monkeypatch.setattr(cv2, "resize", forbidden)
    assert global_template_translations(old, np.broadcast_to(True, old.shape), np.zeros((100, 100), np.uint8)) == []


def test_coverage_downsample_is_conservative_for_noninteger_cells():
    seen = np.ones((41, 53), dtype=bool)
    seen[19, 22] = False
    covered = relocalization._covered_grid(seen, (29, 37), lambda: False)
    for y in range(29):
        for x in range(37):
            region = seen[int(np.floor(y * 41 / 29)):int(np.ceil((y + 1) * 41 / 29)),
                          int(np.floor(x * 53 / 37)):int(np.ceil((x + 1) * 53 / 37))]
            assert bool(covered[y, x]) == bool(region.all())
