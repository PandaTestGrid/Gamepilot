"""Bounded simulated blur regressions; real latest failure contains no arrow."""
import cv2
import numpy as np
import pytest

from gamepilot.nav.raw_arrow_matcher import analyze

from .test_fixed_arrow_matcher import profile
from .test_raw_arrow_matcher import replay


@pytest.mark.parametrize('name,expected', [('fixed_arrow_movement_failure.json', 246),
                                           ('fixed_arrow_movement_failure_04.json', 102)])
@pytest.mark.parametrize('kind', ['gaussian-.6', 'gaussian-1', 'horizontal-3', 'vertical-3'])
def test_modest_current_frame_blur_keeps_measured_direction(name, expected, kind):
    image, data = replay(name)
    if kind.startswith('gaussian'):
        blurred = cv2.GaussianBlur(image, (3, 3), .6 if kind.endswith('.6') else 1.)
    else:
        blurred = cv2.blur(image, (3, 1) if kind.startswith('horizontal') else (1, 3))
    result = analyze(blurred, profile(data))
    assert result['status'] == 'matched', result
    assert abs(result['selected']['angle'] - expected) <= 3
    assert result['selected']['appearance'] >= .7
    assert result['selected']['edgeCoverage'] >= .8
    assert result['selected']['reverseCoverage'] >= .7
    assert result['selected']['edgePolarity'] >= .75


@pytest.mark.parametrize('name,expected,sigma', [('fixed_arrow_movement_failure.json', 246, 1.5),
                                               ('fixed_arrow_movement_failure_04.json', 102, 1.5),
                                               ('fixed_arrow_movement_failure_04.json', 102, 2.)])
def test_measured_blurred_reference_restores_only_supported_native_direction(name, expected, sigma):
    image, data = replay(name)
    result = analyze(cv2.GaussianBlur(image, (5, 5) if sigma == 1.5 else (7, 7), sigma), profile(data))
    assert result['status'] == 'matched', result
    assert abs(result['selected']['angle'] - expected) <= 5
    assert result['diagnostics']['fallbackAttempted']
    assert result['diagnostics']['fallbackMatched']
    assert result['selected']['appearance'] >= .7
    assert result['selected']['edgeCoverage'] >= .8
    assert result['selected']['reverseCoverage'] >= .7
    assert result['selected']['edgePolarity'] >= .75


@pytest.mark.parametrize('kind', ['gaussian-2', 'vertical-5'])
def test_severe_blur_without_sufficient_native_evidence_does_not_reuse_heading(kind):
    image, data = replay('fixed_arrow_movement_failure.json')
    assert analyze(image, profile(data))['status'] == 'matched'
    blurred = cv2.GaussianBlur(image, (7, 7), 2.) if kind == 'gaussian-2' else cv2.blur(image, (1, 5))
    result = analyze(blurred, profile(data))
    assert result['status'] == 'not_found'
    assert 'selected' not in result
    assert result['diagnostics']['proposalCount'] > 0
    assert result['diagnostics']['rejected']['appearance'] > 0


def test_latest_real_blank_blue_roi_is_not_misdiagnosed_as_arrow():
    image, data = replay('raw_arrow_blur_failure.json')
    result = analyze(image, profile(data))
    assert result['status'] == 'not_found'
    assert result['diagnostics']['proposalCount'] == 0
    assert result['diagnostics']['bestProposalScore'] is None
    assert result['diagnostics']['bestNativeEvidence'] is None
    assert np.isfinite(result['diagnostics']['frameSharpness'])
    assert 'selected' not in result
