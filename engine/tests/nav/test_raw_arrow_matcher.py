"""Raw native appearance and edge matching, including independent negatives."""
import base64
import json
from pathlib import Path

import cv2
import numpy as np
import pytest

from gamepilot.nav.raw_arrow_matcher import analyze

from .test_fixed_arrow_matcher import fixture, profile, sample
from .test_fixed_arrow_matcher import replay as synthetic_replay


def replay(name):
    saved = json.loads((Path(__file__).parent / 'fixtures' / name).read_text(encoding='utf-8'))
    image = cv2.imdecode(np.frombuffer(base64.b64decode(saved['image'].split(',')[1]), np.uint8), 1)
    return image, saved['reference']


@pytest.mark.parametrize('name,expected', [('fixed_arrow_movement_failure.json', 246),
                                           ('fixed_arrow_movement_failure_04.json', 102)])
def test_raw_native_actual_present_arrow_without_color_mask(name, expected):
    image, data = replay(name)
    result = analyze(image, profile(data))
    assert result['status'] == 'matched', result
    assert abs(result['selected']['angle'] - expected) < 5
    assert result['selected']['appearance'] >= .7
    assert result['selected']['edgeCoverage'] >= .8
    assert result['selected']['reverseCoverage'] >= .7
    assert result['selected']['edgePolarity'] >= .75
    json.dumps(result)  # RPC-safe scalars, no ndarray or numpy integer leakage.


@pytest.mark.parametrize('name', ['fixed_arrow_movement_failure_02.json', 'fixed_arrow_movement_failure_03.json'])
def test_real_absent_arrow_cannot_authorize_heading(name):
    image, data = replay(name)
    assert analyze(image, profile(data))['status'] == 'not_found'


def test_uniform_frame_cannot_vote_through_nan():
    image, data = replay('fixed_arrow_movement_failure.json')
    assert analyze(np.full_like(image, 128), profile(data))['status'] == 'not_found'


@pytest.mark.parametrize('angle', [0, 27, 90, 183, 270])
def test_rotated_native_arrow_on_different_background(angle):
    image, mask = fixture('arrow')
    result = analyze(synthetic_replay(mask, angle), profile(sample(image)))
    assert result['status'] == 'matched', result
    distance = abs((result['selected']['angle'] - angle + 180) % 360 - 180)
    assert distance <= 3


def test_same_two_icons_are_ambiguous_not_one_selected():
    image, mask = fixture('arrow')
    current = np.full_like(image, (24, 36, 48))
    current[np.roll(mask, -25, axis=1) != 0] = (20, 210, 240)
    current[np.roll(mask, 25, axis=1) != 0] = (20, 210, 240)
    result = analyze(current, profile(sample(image)))
    assert result['status'] == 'ambiguous', result
    assert 'selected' not in result


@pytest.mark.parametrize('kind', ['mirror', 'circle'])
def test_nonarrow_or_wrong_handed_native_shape_rejected(kind):
    image, mask = fixture('hook')
    wrong = np.fliplr(mask).copy() if kind == 'mirror' else np.zeros_like(mask)
    if kind == 'circle':
        cv2.circle(wrong, (65, 50), 14, 1, -1)
    current = np.full_like(image, (24, 36, 48))
    current[wrong != 0] = (20, 210, 240)
    result = analyze(current, profile(sample(image)))
    assert result['status'] != 'matched', result


@pytest.mark.parametrize('field,value', [('center', [float('nan'), .5]),
                                        ('tip', [2., .5]), ('polygon', [[0, 0], [1, 1]])])
def test_invalid_reference_geometry_rejected(field, value):
    image, data = replay('fixed_arrow_movement_failure.json')
    data[field] = value
    with pytest.raises(ValueError):
        analyze(image, profile(data))


def test_fixed_reference_dimensions_and_native_budget_are_enforced():
    image, data = replay('fixed_arrow_movement_failure.json')
    with pytest.raises(ValueError):
        analyze(image[:-1], profile(data))
    with pytest.raises(ValueError):
        analyze(np.zeros((513, 90, 3), np.uint8), profile(data))


def test_same_reference_exact_self_match_uses_raw_scheme():
    _image, data = replay('fixed_arrow_movement_failure.json')
    reference = cv2.imdecode(np.frombuffer(base64.b64decode(data['image'].split(',')[1]), np.uint8), 1)
    result = analyze(reference, profile(data))
    assert result['status'] == 'matched'
    assert result['method'] == 'raw_template'
    assert '_mask' not in result


def test_real_present_absent_present_sequence_never_reuses_heading():
    image, data = replay('fixed_arrow_movement_failure.json')
    absent, _ = replay('fixed_arrow_movement_failure_02.json')
    calibration = profile(data)
    first = analyze(image, calibration)
    missing = analyze(absent, calibration)
    recovered = analyze(image, calibration)
    assert first['status'] == recovered['status'] == 'matched'
    assert missing['status'] == 'not_found'
    assert not missing.get('selected')
    assert missing['candidates'] == []
    assert recovered['selected']['angle'] == first['selected']['angle']


def test_symmetric_native_reference_remains_ambiguous():
    image, mask = fixture('symmetric')
    result = analyze(synthetic_replay(mask, 27), profile(sample(image)))
    assert result['status'] == 'ambiguous', result
