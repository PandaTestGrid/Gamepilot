"""Frozen real movement failure and independent shape-score safety checks."""
import base64
import json
from pathlib import Path

import cv2
import numpy as np
import pytest

from gamepilot.nav import fixed_arrow_matcher as matcher
from gamepilot.nav.arrow_shape_score import shape_scores


def test_actual_movement_failure_recovered_with_unchanged_acceptance_gates():
    path = Path(__file__).parent / 'fixtures/fixed_arrow_movement_failure.json'
    saved = json.loads(path.read_text(encoding='utf-8'))
    assert saved['reason'] == 'shape_mismatch' and saved['diagnostics']['bestScore'] < .86
    image = cv2.imdecode(np.frombuffer(base64.b64decode(saved['image'].split(',')[1]), np.uint8), 1)
    reference = saved['reference']
    profile = {'activeTargetId': 'player', 'targets': [{'id': 'player', 'samples': [reference]}]}
    result = matcher.analyze(image, profile)
    assert matcher.MIN_SCORE == .86 and matcher.MARGIN == .035
    assert result['status'] == 'matched', result
    assert result['selected']['score'] >= matcher.MIN_SCORE
    assert result['diagnostics']['scoreMargin'] > matcher.MARGIN
    # Current native screenshot visibly points down-left, not reference up-left.
    assert 235 <= result['selected']['angle'] <= 255
    assert result['diagnostics']['foregroundPixels'] == saved['diagnostics']['foregroundPixels']


@pytest.mark.parametrize('name', ['fixed_arrow_movement_failure_02.json', 'fixed_arrow_movement_failure_03.json'])
def test_real_absent_arrow_does_not_inherit_a_heading(name):
    saved = json.loads((Path(__file__).parent / 'fixtures' / name).read_text(encoding='utf-8'))
    image = cv2.imdecode(np.frombuffer(base64.b64decode(saved['image'].split(',')[1]), np.uint8), 1)
    profile = {'activeTargetId': 'player', 'targets': [{'id': 'player', 'samples': [saved['reference']]}]}
    result = matcher.analyze(image, profile)
    assert result['status'] == 'not_found'
    assert result['reason'] == 'no_foreground'
    assert 'selected' not in result


@pytest.mark.parametrize('kind', ['mirror', 'circle'])
def test_symmetric_sampling_does_not_accept_wrong_handed_or_round_shape(kind):
    from .test_fixed_arrow_matcher import fixture, profile, sample
    image, mask = fixture('hook')
    if kind == 'mirror':
        wrong = np.fliplr(mask).copy()
    else:
        wrong = np.zeros_like(mask)
        cv2.circle(wrong, (65, 50), 14, 1, -1)
    current = np.full_like(image, (24, 36, 48))
    current[wrong != 0] = (20, 210, 240)
    result = matcher.analyze(current, profile(sample(image)))
    assert result['status'] == 'not_found'
    assert 'selected' not in result


def test_symmetric_score_is_independent_of_observation_order():
    first = np.zeros((30, 30), np.uint8)
    cv2.fillPoly(first, [np.array([[15, 3], [3, 25], [15, 20], [25, 25]])], 1)
    second = first.copy()
    second[3:6] = 0
    forward = float(shape_scores(first, second, int(second.sum()))[0, 0])
    reverse = float(shape_scores(second, first, int(first.sum()))[0, 0])
    assert forward == pytest.approx(reverse, abs=1e-6)


def test_identical_native_support_scores_one():
    mask = np.zeros((30, 30), np.uint8)
    cv2.fillPoly(mask, [np.array([[15, 3], [3, 25], [15, 20], [25, 25]])], 1)
    assert abs(float(shape_scores(mask, mask, int(mask.sum()))[0, 0]) - 1) < 1e-6


def test_soft_samples_cannot_rescue_insufficient_filled_support():
    mask = np.zeros((30, 30), np.uint8)
    mask[5:25, 10:20] = 1
    current = mask.copy()
    current[5:18] = 0
    exact = 2 * np.count_nonzero(mask & current) / (mask.sum() + current.sum())
    score = float(shape_scores(mask, current, int(current.sum()))[0, 0])
    assert exact < .8
    assert abs(score - exact) < 1e-6
    assert score < matcher.MIN_SCORE
