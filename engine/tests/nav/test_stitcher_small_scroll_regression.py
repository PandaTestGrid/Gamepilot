"""Small-scroll admission must preserve native pixels and reject unrelated frames."""
import json
import os
from pathlib import Path

import cv2
import numpy as np
import pytest

from gamepilot.core.image_codec import read_image_file
from gamepilot.nav.stitcher import ERROR_UNALIGNED, Outcome, Stitcher

from .test_registration_thin_text_sequence import thin_settings_page


@pytest.mark.parametrize('phase', [.25, .45, .5, .55, .75, 1.5, 5.25])
def test_repeated_small_fractional_scroll_does_not_become_alignment_error(phase):
    original = thin_settings_page()[:570]
    moved = cv2.warpAffine(original, np.float32([[1, 0, 0], [0, 1, -phase]]),
                           (original.shape[1], original.shape[0]), borderMode=cv2.BORDER_REPLICATE)
    stitcher = Stitcher()
    assert stitcher.feed(original) is Outcome.PLACED
    for _ in range(8):
        outcome = stitcher.feed(moved)
        assert outcome in (Outcome.PLACED, Outcome.UNCHANGED), stitcher.last_diagnostic
        assert stitcher.error is None
        assert abs(stitcher.frame_rect[1] - phase) <= 1
    # Compensation is verification-only; first-writer pixels must remain exact.
    assert np.array_equal(stitcher.image()[:570], original)


def test_small_scroll_fix_does_not_admit_unrelated_content():
    stitcher = Stitcher()
    assert stitcher.feed(thin_settings_page()[:570]) is Outcome.PLACED
    before = stitcher.image().copy()
    unrelated = np.random.default_rng(9918).integers(0, 256, (570, 632, 3), np.uint8)
    for _ in range(8):
        assert stitcher.feed(unrelated) is Outcome.UNALIGNED
    assert stitcher.error == ERROR_UNALIGNED
    assert np.array_equal(stitcher.image(), before)


@pytest.mark.parametrize('scan_id', [
    '7299542dde384a2c849fbeb3fb507d60',
    '70a3453c8ac74dcca84a2dc0f32703a2',
])
def test_private_small_scroll_trace_recovers_without_alignment_error(scan_id):
    root = os.environ.get('GAMEPILOT_REAL_REGISTRATION_FIXTURES')
    if not root:
        pytest.skip('Set GAMEPILOT_REAL_REGISTRATION_FIXTURES to private diagnostics root')
    directory = Path(root) / scan_id
    trace = json.loads((directory / 'trace.json').read_text(encoding='utf-8'))
    stitcher = Stitcher()
    for record in trace['frames']:
        outcome = stitcher.feed(read_image_file(directory / record['file']))
        # Transient Android stretch/rendering may legitimately fail translation
        # evidence. Once stable native pixels return, recovery must be automatic.
    assert outcome in (Outcome.PLACED, Outcome.UNCHANGED), (
        record['metadata']['frameIndex'], stitcher.last_diagnostic)
    assert stitcher.error is None
    assert stitcher.placed >= 2
