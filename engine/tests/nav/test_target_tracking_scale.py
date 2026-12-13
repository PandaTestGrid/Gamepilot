"""Deterministic bounded-scale matching without changing the selected template."""
import cv2
import numpy as np
import pytest

from gamepilot.nav.target_tracking import TargetTracker

_SHAPE = (256, 384)


def _marker():
    # Texture at several spatial frequencies, with no clipped brightness offsets.
    noise = np.random.default_rng(73).integers(40, 180, (40, 48), dtype=np.uint8)
    return cv2.GaussianBlur(noise, (7, 7), 1.5)


def _frame(*placements, offset=0):
    image = np.full(_SHAPE, 15 + offset, np.uint8)
    for x, y, scale in placements:
        patch = cv2.resize(_marker(), (round(48 * scale), round(40 * scale)),
                           interpolation=cv2.INTER_LINEAR)
        height, width = patch.shape
        image[y:y+height, x:x+width] = patch + offset
    return image


def _tracker(**kwargs):
    return TargetTracker(_frame((20, 30, 1)), (20/384, 30/256, 48/384, 40/256),
                         **kwargs)


@pytest.mark.parametrize('scale', [.85, .9, .95, 1, 1.05, 1.1, 1.15])
@pytest.mark.parametrize('offset', [0, 35])
def test_shifted_scaled_marker_preserves_threshold_and_returns_scaled_geometry(scale, offset):
    tracker = _tracker()
    result = tracker.match(_frame((190, 110, scale), offset=offset))
    assert tracker.min_score == .75
    assert result['found']
    assert result['score'] > .99
    width, height = round(48 * scale), round(40 * scale)
    assert result['bbox'] == pytest.approx((190/384, 110/256, width/384, height/256))
    assert (result['x'], result['y']) == pytest.approx(
        ((190 + width/2)/384, (110 + height/2)/256))


@pytest.mark.parametrize('scales', [(.85, .85), (1.15, 1.15), (.85, 1.15), (1, 1.1)])
@pytest.mark.parametrize('margin', [0, .05])
def test_two_spatially_distinct_markers_reject_across_scales(scales, margin):
    result = _tracker(ambiguity_margin=margin).match(
        _frame((10, 10, scales[0]), (190, 110, scales[1]), offset=25))
    assert result['found'] is False
    assert result['reason'] == 'ambiguous'
    assert 'bbox' not in result


def test_overlapping_scale_candidates_for_one_marker_are_not_ambiguous():
    marker = _marker()
    frame = _frame((100, 80, 1.05))
    # This fixture genuinely yields competing above-threshold scale hypotheses.
    peaks = [cv2.minMaxLoc(cv2.matchTemplate(
        frame, cv2.resize(marker, (round(48*s), round(40*s))),
        cv2.TM_CCOEFF_NORMED))[1] for s in (1, 1.05, 1.1)]
    assert sum(score > .75 for score in peaks) >= 2
    assert _tracker().match(frame)['found']


@pytest.mark.parametrize('kind', ['blank', 'unrelated', 'resolution'])
def test_multiscale_search_fails_closed(kind):
    frame = np.full(_SHAPE, 90, np.uint8)
    reason = 'low_confidence'
    if kind == 'unrelated':
        frame = np.random.default_rng(91).integers(0, 256, _SHAPE, dtype=np.uint8)
    elif kind == 'resolution':
        frame = cv2.resize(_frame((20, 30, 1)), (300, 200))
        reason = 'resolution_changed'
    result = _tracker().match(frame)
    assert result['found'] is False
    assert result['reason'] == reason
    assert 'x' not in result
    assert 'bbox' not in result


def test_scale_matches_do_not_update_template_or_accumulate_scale_drift():
    tracker = _tracker()
    original = tracker._template.copy()
    for scale in (.85, 1.15, .9, 1.1, 1):
        assert tracker.match(_frame((100, 80, scale), offset=20))['found']
    assert np.array_equal(tracker._template, original)
    assert tracker.match(_frame((100, 80, 1)))['score'] > .99
