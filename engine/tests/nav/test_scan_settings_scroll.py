"""Blank margins must not veto verified native settings-list motion."""
import os
from pathlib import Path

import cv2
import numpy as np
import pytest

from gamepilot.nav.registration import verify_overlap
from gamepilot.nav.stitcher import Outcome, Stitcher


def test_left_aligned_content_with_blank_margin():
    rng = np.random.default_rng(82)
    a = np.full((512, 1000), 220, np.uint8)
    for x, y in ((40, 40), (220, 40), (40, 320), (220, 320)):
        a[y:y + 90, x:x + 90] = cv2.GaussianBlur(
            rng.integers(25, 230, (90, 90), np.uint8), (3, 3), .6)
    b = np.clip(a.astype(np.int16) + 15, 0, 255).astype(np.uint8)
    assert verify_overlap(a, np.ones(a.shape, bool), b) is not None
    wrong = np.roll(b, 1, axis=1)
    assert verify_overlap(a, np.ones(a.shape, bool), wrong) is None


def test_actual_settings_scroll_with_stationary_pointer_trace():
    root = (Path(os.environ.get('APPDATA', '')) / 'gamepilot/nav-maps/diagnostics/default'
            / '1a8320b9a59e4b9fb83f78db0ad36c6d')
    if not (root / 'current.png').is_file():
        pytest.skip('Private local settings capture unavailable')
    old = cv2.imread(str(root / 'reference.png'))
    new = cv2.imread(str(root / 'current.png'))
    stitcher = Stitcher()
    assert stitcher.feed(old) is Outcome.PLACED
    assert stitcher.feed(new) is Outcome.PLACED
    assert stitcher.frame_rect[:2] == (0, 102)
    assert stitcher.size == (656, 837)
