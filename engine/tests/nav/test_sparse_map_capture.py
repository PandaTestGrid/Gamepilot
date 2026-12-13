"""Sparse native landmarks must remain trackable despite local animation."""
import os
from pathlib import Path

import cv2
import pytest

from gamepilot.nav.stitcher import Outcome, Stitcher


def capture(name):
    root = Path(os.environ.get('APPDATA', '')) / 'gamepilot/nav-maps/diagnostics/default' / name
    if not (root / 'current.png').is_file():
        pytest.skip('Private local capture unavailable')
    return cv2.imread(str(root / 'reference.png')), cv2.imread(str(root / 'current.png'))


def test_map_landmarks_translate_despite_animated_ring():
    old, new = capture('c91fa7719d0444f3a604324a267c0f05')
    stitcher = Stitcher()
    assert stitcher.feed(old) is Outcome.PLACED
    assert stitcher.feed(new) is Outcome.PLACED
    assert stitcher.frame_rect[:2] == (-164, 0)


def test_nonrigid_cinematic_does_not_become_map_motion():
    old, new = capture('e7f45254158d4859b7470e2a8d1f5615')
    stitcher = Stitcher()
    assert stitcher.feed(old) is Outcome.PLACED
    assert stitcher.feed(new) is Outcome.UNALIGNED
