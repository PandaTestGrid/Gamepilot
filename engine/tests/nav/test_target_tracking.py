"""Synthetic target matching only: no devices, OCR, or arrival assertions."""
import math

import numpy as np
import pytest

from gamepilot.nav.target_tracking import TargetTracker, target_direction


def marker():
    return np.random.default_rng(42).integers(20, 235, (16, 20, 3), dtype=np.uint8)


def image_at(x=30, y=20):
    image = np.full((100, 160, 3), 5, np.uint8)
    image[y:y+16, x:x+20] = marker()
    return image


def tracker(**kwargs):
    return TargetTracker(image_at(), [30/160, 20/100, 20/160, 16/100], **kwargs)


def test_tracks_shifted_marker_full_frame_and_returns_normalized_geometry():
    found = tracker().match(image_at(112, 68))
    assert found['found']
    assert found['score'] > .99
    assert found['bbox'] == pytest.approx((112/160, 68/100, 20/160, 16/100))
    assert (found['x'], found['y']) == pytest.approx((122/160, 76/100))


def test_template_is_copied_not_modified_by_source():
    original = image_at()
    target = TargetTracker(original, [.1875, .2, .125, .16])
    original[:] = 0
    assert target.match(image_at(90, 50))['found']


def test_missing_marker_and_flat_search_not_found():
    result = tracker().match(np.zeros((100, 160, 3), np.uint8))
    assert not result['found']
    assert result['reason'] == 'low_confidence'
    assert 'x' not in result


@pytest.mark.parametrize('margin', [.05, 0])
def test_repeated_identical_markers_are_ambiguous(margin):
    image = image_at()
    image[60:76, 100:120] = marker()
    result = tracker(ambiguity_margin=margin).match(image)
    assert result['found'] is False
    assert result['reason'] == 'ambiguous'
    assert 'bbox' not in result


def test_flat_template_rejected():
    with pytest.raises(ValueError, match='纹理不足'):
        TargetTracker(np.zeros((100, 160, 3), np.uint8), [.1, .1, .2, .2])


@pytest.mark.parametrize('roi', [None, [], [0, 0, 1], [-.1, 0, .1, .1], [0, 0, 0, .1],
                                 [.9, .1, .2, .2], [0, 0, math.nan, 1], [True, 0, 1, 1]])
def test_invalid_roi_is_rejected(roi):
    with pytest.raises(ValueError):
        TargetTracker(image_at(), roi)


def test_tiny_roi_is_rejected():
    with pytest.raises(ValueError, match='太小'):
        TargetTracker(image_at(), [.1, .1, .001, .001])


def test_full_frame_roi_is_valid_and_resolution_change_is_not_guessed():
    target = TargetTracker(image_at(), [0, 0, 1, 1])
    assert target.match(image_at())['found']
    result = target.match(np.zeros((80, 160, 3), np.uint8))
    assert result['found'] is False and result['reason'] == 'resolution_changed'
    assert not {'x', 'y', 'bbox'} & result.keys()
    assert result['candidates'] == []


@pytest.mark.parametrize('x,expected', [(.5, (0, -1)), (.48, (0, -1)),
                                      (.1, (-math.sqrt(.5), -math.sqrt(.5))),
                                      (.9, (math.sqrt(.5), -math.sqrt(.5)))])
def test_camera_relative_steering_has_unit_length(x, expected):
    vector = target_direction(x)
    assert vector == pytest.approx(expected)
    assert math.hypot(*vector) == pytest.approx(1)


@pytest.mark.parametrize('x,deadzone', [(math.nan, .08), (True, .08), (-.1, .08), (1.1, .08),
                                      (.5, -.01), (.5, .51), (.5, math.inf)])
def test_steering_invalid_input_is_rejected(x, deadzone):
    with pytest.raises(ValueError):
        target_direction(x, deadzone)


def test_numeric_label_changes_do_not_claim_arrival_or_distance():
    image = image_at(80, 50)
    result = tracker().match(image)
    assert result['found']
    assert not {'arrived', 'distance', 'meters'} & result.keys()
