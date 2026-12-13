"""Bounded source-phase normalization; native admission remains strict."""
import json
import os
from pathlib import Path

import cv2
import numpy as np
import pytest

from gamepilot.nav import source_pose
from gamepilot.nav.registration import to_gray, verify_overlap
from gamepilot.nav.source_pose import SourceAnchor, estimate_pose
from gamepilot.nav.stitcher import Outcome, Stitcher

from .source_pose_fixtures import header_animation_frames
from .test_registration_thin_text_sequence import thin_settings_page


def test_normalization_deduplicates_source_votes_without_integer_pose_drift(monkeypatch):
    gray = to_gray(thin_settings_page()[:570])
    anchors = tuple(SourceAnchor.capture(i, gray, (0., 0.)) for i in range(2))
    # Two integer proposals describe the SAME continuous location. Neither is
    # allowed to create an additional independent anchor vote.
    monkeypatch.setattr(source_pose, 'feature_translations', lambda *args: [(0, 0), (0, 1)])
    estimate = estimate_pose(anchors, gray)
    assert estimate.status == 'unique'
    assert estimate.anchor_ids == (0, 1)
    assert len(estimate.hypotheses) == 2
    assert max(map(abs, estimate.pose)) < .1
    for old, new in ((gray[1:], gray[:-1]), (gray[:-1], gray[1:])):
        assert verify_overlap(old, np.ones_like(old, bool), new) is None


def test_fixed_header_cannot_normalize_unrelated_body_into_source_support():
    frames = list(header_animation_frames(unrelated=True, varying_phase=False))
    gray = to_gray(frames[0][2])
    anchors = tuple(SourceAnchor.capture(i, gray, (0., 0.)) for i in range(2))
    result = estimate_pose(anchors, to_gray(frames[1][2]))
    assert result.status == 'insufficient' and result.pose is None


def test_private_real_e03_normalized_source_sequence():
    root = os.environ.get('GAMEPILOT_REAL_REGISTRATION_FIXTURES')
    if not root:
        pytest.skip('Set GAMEPILOT_REAL_REGISTRATION_FIXTURES to private diagnostics root')
    directory = Path(root) / 'e03ab22c9ffb4c76aa14d300c6adfe46'
    frames = json.loads((directory / 'trace.json').read_text(encoding='utf-8'))['frames']
    stitcher = Stitcher()
    outcomes = []
    for index, record in enumerate(frames):
        image = cv2.imdecode(np.fromfile(directory / record['file'], np.uint8), cv2.IMREAD_COLOR)
        assert image is not None
        outcome = stitcher.feed(image)
        outcomes.append(outcome)
        expected_y = 0 if index == 0 else 90 if index < 3 else 180
        assert abs(stitcher.frame_rect[1] - expected_y) <= 1
        assert stitcher.frame_rect[0] == 0
        assert outcome in (Outcome.PLACED, Outcome.UNCHANGED)
    assert len(frames) == 11 and stitcher.placed == 3
    assert outcomes[3] is Outcome.PLACED
    assert all(outcome is Outcome.UNCHANGED for outcome in outcomes[4:])
    assert stitcher.frame_rect[1] in (179, 180)
