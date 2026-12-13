"""Quantization must not hide distributed dark terrain, or authorize aliases."""
import os
from pathlib import Path

import cv2
import numpy as np
import pytest

from gamepilot.nav.quantized_terrain import verify_quantized_terrain
from gamepilot.nav.stitcher import Outcome, Stitcher


def terrain():
    noise = np.random.default_rng(48).normal(size=(400, 600)).astype(np.float32)
    return np.clip(25 + 5 * cv2.GaussianBlur(noise, (0, 0), 1), 0, 255).astype(np.uint8)


def test_native_pose_passes_without_modifying_pixels():
    old = terrain()
    before = old.copy()
    assert verify_quantized_terrain(old, np.ones_like(old, bool), old.copy()) is not None
    np.testing.assert_array_equal(old, before)


@pytest.mark.parametrize('kind', ['wrong', 'independent', 'aperture', 'repeated', 'mixed'])
def test_wrong_or_ambiguous_motion_is_rejected(kind):
    old = terrain()
    new = old.copy()
    if kind == 'wrong':
        new = np.roll(old, 1, axis=1)
    elif kind == 'independent':
        new = np.flip(old, axis=0).copy()
    elif kind == 'aperture':
        old = np.tile(old[0], (400, 1))
        new = old.copy()
    elif kind == 'repeated':
        old = np.tile(old[:4, :4], (100, 150))
        new = old.copy()
    elif kind == 'mixed':
        new[:, 300:] = np.roll(new[:, 300:], 2, axis=0)
    assert verify_quantized_terrain(old, np.ones_like(old, bool), new) is None


def test_real_dark_map_can_extend_at_verified_native_pose():
    root = Path(os.environ.get('APPDATA', '')) / 'gamepilot/nav-maps/diagnostics/default/df074d16a1c64fcdb94d37b651f203e4'
    if not (root / 'current.png').is_file():
        pytest.skip('Private local capture unavailable')
    old, new = cv2.imread(str(root / 'reference.png')), cv2.imread(str(root / 'current.png'))
    target = Stitcher()
    assert target.feed(old) is Outcome.PLACED
    assert target.feed(new) is Outcome.PLACED
    assert target.frame_rect[:2] == (232, -5)
    np.testing.assert_array_equal(target.image()[5:, :old.shape[1]], old)
