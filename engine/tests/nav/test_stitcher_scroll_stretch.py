"""Transient stretch waits without committing deformed pixels or losing history."""
import json
import os
from pathlib import Path

import cv2
import numpy as np
import pytest

from gamepilot.core.image_codec import read_image_file
from gamepilot.nav.stitcher import Outcome, Stitcher

from .test_scroll_deformation import _page


def test_verified_vertical_stretch_waits_then_rigid_scroll_recovers():
    native = _page()
    page = cv2.cvtColor(native, cv2.COLOR_GRAY2BGR)
    reference = page[:600]
    stretch = cv2.warpAffine(reference, np.float32([[1, 0, 0], [0, 1.018, -30]]),
                             (607, 600), borderMode=cv2.BORDER_REPLICATE)
    stitcher = Stitcher()
    assert stitcher.feed(reference) is Outcome.PLACED
    anchors = stitcher._source_anchors
    for _ in range(8):
        assert stitcher.feed(stretch) is Outcome.WAITING, stitcher.last_diagnostic
        assert stitcher.error is None
        assert stitcher.frame_rect[:2] == (0, 0)
        assert stitcher._source_anchors is anchors
        assert np.array_equal(stitcher.image(), reference)
    assert stitcher.feed(page[22:622]) is Outcome.PLACED
    assert stitcher.frame_rect[:2] == (0, 22)
    assert np.array_equal(stitcher.image()[:600], reference)


def test_private_android_edge_stretch_never_commits_or_accumulates_error():
    root = os.environ.get('GAMEPILOT_REAL_REGISTRATION_FIXTURES')
    if not root:
        pytest.skip('Set GAMEPILOT_REAL_REGISTRATION_FIXTURES to private diagnostics root')
    directory = Path(root) / 'fef9133cc94149678f088901a259903a'
    stitcher = Stitcher()
    reference = read_image_file(directory / 'reference.png')
    assert stitcher.feed(reference) is Outcome.PLACED
    trace = json.loads((directory / 'trace.json').read_text(encoding='utf-8'))
    waiting = 0
    for record in trace['frames'][8:]:
        outcome = stitcher.feed(read_image_file(directory / record['file']))
        assert outcome in (Outcome.WAITING, Outcome.UNALIGNED), stitcher.last_diagnostic
        waiting += outcome is Outcome.WAITING
        assert stitcher.error is None
        assert np.array_equal(stitcher.image(), reference)
        assert stitcher.placed == 1
    assert waiting >= 1
