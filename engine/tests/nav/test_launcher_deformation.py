"""Scale animation can request waiting, never a geometric placement."""

import os
from pathlib import Path

import cv2
import numpy as np
import pytest

from gamepilot.nav.launcher_deformation import is_launcher_deformation


def _foreground(seed=12):
    rng = np.random.default_rng(seed)
    fg = np.zeros((640, 640), np.uint8)
    for x, y in [(80, 460), (250, 460), (430, 460), (230, 170)]:
        patch = rng.integers(40, 240, (90, 90), dtype=np.uint8)
        patch = cv2.GaussianBlur(patch, (3, 3), .6)
        fg[y:y + 90, x:x + 90] = patch
    return fg


def _pair(scale=.97, seed=12):
    yy, xx = np.indices((640, 640))
    wallpaper = (80 + xx * .08 + yy * .05 + 8 * np.sin(xx / 55)).astype(np.uint8)
    fg = _foreground(seed)
    transform = cv2.getRotationMatrix2D((320, 320), 0, scale)
    warped = cv2.warpAffine(fg, transform, (640, 640))
    return np.where(fg > 0, fg, wallpaper), np.where(warped > 0, warped, wallpaper)


@pytest.mark.parametrize('scale', [.96, .979, 1.02, 1.04])
def test_small_foreground_scale_or_restoration_waits(scale):
    a, b = _pair(scale)
    assert is_launcher_deformation(a, b)
    assert is_launcher_deformation(b, a)


@pytest.mark.parametrize('scale', [.8, .9, 1., 1.15])
def test_large_scale_or_static_is_not_deformation(scale):
    assert not is_launcher_deformation(*_pair(scale))


def test_translation_unrelated_and_independent_layer():
    a, _ = _pair()
    translated = cv2.warpAffine(a, np.float32([[1, 0, 6], [0, 1, -4]]), (640, 640))
    assert not is_launcher_deformation(a, translated)
    _, unrelated = _pair(seed=52)
    assert not is_launcher_deformation(a, unrelated)
    independent = a.copy()
    independent[460:550, 80:170] = np.roll(a[460:550, 80:170], 4, axis=1)
    assert not is_launcher_deformation(a, independent)


def test_global_zoom_has_no_stationary_background():
    a, _ = _pair()
    b = cv2.warpAffine(a, cv2.getRotationMatrix2D((320, 320), 0, .97), (640, 640))
    assert not is_launcher_deformation(a, b)


def test_inputs_unchanged_and_bounded():
    a, b = _pair()
    aa, bb = a.copy(), b.copy()
    is_launcher_deformation(a, b)
    np.testing.assert_array_equal(a, aa)
    np.testing.assert_array_equal(b, bb)
    assert not is_launcher_deformation(np.zeros((1000, 1000), np.uint8), np.zeros((1000, 1000), np.uint8))
    assert not is_launcher_deformation(a.astype(np.float32), b.astype(np.float32))


@pytest.mark.parametrize('filename', ['08-13595.png', '09-13596.png', '14-13604.png'])
def test_local_live_launcher_capture_when_available(filename):
    root = (Path(os.environ.get('APPDATA', '')) / 'gamepilot/nav-maps/diagnostics/default'
            / '6a682f91616b4973b526cd5dc522a29c/trace')
    if not (root / filename).is_file():
        pytest.skip('Private local diagnostic capture not available')
    a = cv2.imread(str(root / '00-13572.png'), cv2.IMREAD_GRAYSCALE)
    b = cv2.imread(str(root / filename), cv2.IMREAD_GRAYSCALE)
    assert is_launcher_deformation(a, b)
