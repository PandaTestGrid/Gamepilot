"""Band proposals must keep bounded spatial consensus and strict full pixels."""
import os
from pathlib import Path

import cv2
import numpy as np
import pytest

from gamepilot.nav.native_phase import band_consensus, verify_band_phase
from gamepilot.nav.registration import to_gray, verify_overlap
from gamepilot.nav.source_pose import SourceAnchor, estimate_pose

from .source_pose_fixtures import header_animation_frames, repeated_row_frames


def test_band_consensus_requires_three_complete_link_finite_bounded_votes(monkeypatch):
    image = np.zeros((256, 100), np.uint8)
    def run(votes):
        iterator = iter(votes)
        monkeypatch.setattr(cv2, 'phaseCorrelate', lambda *args: next(iterator))
        return band_consensus(image, image)
    assert run([((0., .18), .99), ((.01, .2), .99), ((0., .16), .9), ((4., 0.), .99)]) is not None
    assert run([((0., 0.), .99), ((0., .14), .99), ((0., .28), .99), ((0., .42), .99)]) is None
    assert run([((0., 1.06), .99)] * 4) is None
    assert run([((float('nan'), 0.), .99)] * 4) is None
    assert band_consensus(image[:100], image[:100]) is None


def test_unrelated_fixed_header_and_native_wrong_integer_still_reject():
    frames = list(header_animation_frames(unrelated=True, varying_phase=False))
    a, b = to_gray(frames[0][2]), to_gray(frames[1][2])
    assert verify_band_phase(a, b, 0, 0) is None
    assert verify_overlap(a[1:], np.ones_like(a[1:], bool), a[:-1]) is None


def test_periodic_aliases_are_not_dropped_by_band_validation():
    frames = list(repeated_row_frames(unique=False, varying_phase=False))
    a, b = to_gray(frames[0][2]), to_gray(frames[1][2])
    first, second = verify_band_phase(a, b, 0, 107), verify_band_phase(a, b, 0, 197)
    assert first is not None and second is not None
    assert first.score == second.score == 1.
    assert abs((second.dy - second.shift[1]) - (first.dy - first.shift[1])) == 90


def test_private_77dd_reconstructed_two_sources_agree_after_band_fallback():
    root = os.environ.get('GAMEPILOT_REAL_REGISTRATION_FIXTURES')
    if not root:
        pytest.skip('Set GAMEPILOT_REAL_REGISTRATION_FIXTURES to private diagnostics root')
    directory = Path(root) / '77dd43212bf14d7a907a567183704134' / 'trace'
    def load(name):
        return to_gray(cv2.imdecode(np.fromfile(directory / name, np.uint8), cv2.IMREAD_COLOR))
    # Earliest retained UNCHANGED frame is a reconstruction, not the missing
    # original live first frame. No private pixels are stored in this test.
    a, b, current = load('00-2157.png'), load('06-2512.png'), load('08-2514.png')
    early = verify_band_phase(a, current, 0, 400)
    assert early is not None and early.score > .9
    anchors = (SourceAnchor.capture(1, a, (0., 0.)),
               SourceAnchor.capture(7, b, (.00010363036892613309, 351.51318687388346)))
    result = estimate_pose(anchors, current)
    assert result.status == 'unique' and len(result.anchor_ids) == 2
    assert abs(result.pose[1] - 400.81) < .1
