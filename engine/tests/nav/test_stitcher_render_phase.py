"""Latest-frame integer anchoring survives first-source canvas render phases."""
import os
from pathlib import Path

import cv2
import numpy as np
import pytest

from gamepilot.nav.canvas import Canvas
from gamepilot.nav.registration import register, to_gray, verify_overlap
from gamepilot.nav.stitcher import Outcome, Stitcher


def test_latest_phase_anchor_does_not_relax_normal_integer_verification(monkeypatch):
    rng = np.random.default_rng(75)
    gray = cv2.GaussianBlur(rng.integers(0, 256, (180, 200), np.uint8), (0, 0), 1)
    old = cv2.cvtColor(gray, cv2.COLOR_GRAY2BGR)
    stitcher = Stitcher()
    stitcher.feed(old[:140])
    before = stitcher.image().copy()
    # Ordinary wrong integer placement remains invalid without an independently
    # confirmed adjacent-frame motion correction.
    assert verify_overlap(gray[:130], np.ones((130, 200), bool), gray[1:131]) is None
    assert np.array_equal(stitcher.image(), before)


def test_private_latest_news_canvas_phase_disagreement():
    root = os.environ.get('GAMEPILOT_REAL_REGISTRATION_FIXTURES')
    if not root:
        pytest.skip('Set GAMEPILOT_REAL_REGISTRATION_FIXTURES to private diagnostics root')
    path = Path(root) / '80c9a3715ab14435a0c76f8892a32ec7'
    a = cv2.imread(str(path / 'reference.png'))
    b = cv2.imread(str(path / 'current.png'))
    assert a is not None and b is not None
    h, w = a.shape[:2]
    stitcher = Stitcher()
    stitcher.feed(a)
    # The lost earliest source is not fabricated as evidence: this controlled
    # phase variation of the real image reproduces its accumulated-canvas role.
    accumulated = cv2.warpAffine(a, np.float32([[1, 0, 0], [0, 1, -.3]]),
                                 (w, h), borderMode=cv2.BORDER_REPLICATE)
    stitcher._canvas = Canvas()
    stitcher._canvas.place(accumulated, (0, 90))
    stitcher._position = (0, 90)
    proposal = register(stitcher._canvas, to_gray(b), (0, 90))
    assert proposal is not None and (proposal.x, proposal.y) == (0, 179)
    assert verify_overlap(to_gray(a)[89:], np.ones((h - 89, w), bool), to_gray(b)[:-89]) is None
    # This intentionally inconsistent manual fixture has no source observations
    # at world 90. It must not fabricate two independent source-pose votes.
    before = stitcher.image().copy()
    assert stitcher.feed(b) is Outcome.UNALIGNED
    assert np.array_equal(stitcher.image(), before)


def test_private_news_legal_native_crop_sequence_has_consistent_source_pose():
    root = os.environ.get('GAMEPILOT_REAL_REGISTRATION_FIXTURES')
    if not root:
        pytest.skip('Set GAMEPILOT_REAL_REGISTRATION_FIXTURES to private diagnostics root')
    path = Path(root) / '80c9a3715ab14435a0c76f8892a32ec7'
    a = cv2.imread(str(path / 'reference.png'))
    b = cv2.imread(str(path / 'current.png'))
    assert a is not None and b is not None
    h, w = a.shape[:2]
    height = h - 40
    stitcher = Stitcher()
    # Controlled sequence from distinct native crops of the real reference;
    # these are not claimed to be the missing original capture history.
    for top in (0, 20, 40):
        assert stitcher.feed(a[top:top + height]) is Outcome.PLACED
        assert stitcher.frame_rect == (0, top, w, height)
    assert stitcher.feed(b[:height]) is Outcome.PLACED
    assert abs(stitcher.frame_rect[1] - 90) <= 1
    assert stitcher.frame_rect[0] == 0
    # First-source pixels remain exact; no evidence interpolation is committed.
    assert np.array_equal(stitcher.image()[:height], a[:height])
