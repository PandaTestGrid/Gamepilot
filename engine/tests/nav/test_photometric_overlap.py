"""Native-pixel geometric evidence must survive light, not false motion."""

import os
from pathlib import Path

import cv2
import numpy as np
import pytest

from gamepilot.nav.photometric_overlap import verify_photometric_overlap


def _scene(seed=42, size=384):
    rng = np.random.default_rng(seed)
    image = np.full((size, size), 125, np.uint8)
    for _ in range(800):
        x, y = rng.integers(2, size - 16, 2)
        cv2.putText(image, str(rng.integers(10, 99)), (int(x), int(y)),
                    cv2.FONT_HERSHEY_SIMPLEX, .35, float(rng.integers(50, 200)), 1)
    return image.astype(np.float32)


def _verify(a, b):
    return verify_photometric_overlap(a, np.ones(a.shape, bool), b)


@pytest.mark.parametrize('dx,dy', [(0, 0), (.25, 0), (-.3, 0), (0, .3), (0, -.3), (.25, -.25), (-.25, .25), (.5, 0), (-.5, 0), (0, .5)])
@pytest.mark.parametrize('sign', [-1, 1])
def test_signed_2d_lighting_and_bounded_phase(dx, dy, sign):
    old = _scene()
    yy, xx = np.indices(old.shape)
    new = cv2.warpAffine(old, np.float32([[1, 0, dx], [0, 1, dy]]), old.shape[::-1],
                         borderMode=cv2.BORDER_REFLECT101)
    new += sign * (25 + 12 * np.sin(xx / 95) + 8 * np.cos(yy / 110))
    assert _verify(old, new) is not None


@pytest.mark.parametrize('dx,dy', [(1, 0), (-1, 0), (0, 1), (0, -1), (1, -1), (4, 3)])
def test_not_nearest_integer(dx, dy):
    old = _scene()
    new = cv2.warpAffine(old, np.float32([[1, 0, dx], [0, 1, dy]]), old.shape[::-1])
    assert _verify(old, new) is None


@pytest.mark.parametrize('scale', [1.005, 1.02, .98])
def test_stretch_is_not_translation(scale):
    old = _scene()
    transform = cv2.getRotationMatrix2D((192, 192), 0, scale)
    new = cv2.warpAffine(old, transform, old.shape[::-1])
    assert _verify(old, new) is None


def test_unrelated_and_blurred():
    old = _scene()
    assert _verify(old, _scene(84)) is None
    assert _verify(old, cv2.GaussianBlur(old, (0, 0), 1)) is None
    rng = np.random.default_rng(91)
    noise = rng.uniform(30, 220, old.shape).astype(np.float32)
    unrelated = rng.uniform(30, 220, old.shape).astype(np.float32)
    assert _verify(noise, unrelated) is None
    assert _verify(noise, cv2.GaussianBlur(noise, (0, 0), 1)) is None
    assert _verify(old, old * .5 + 50) is None


def test_independent_textured_layers_on_detailed_wallpaper():
    wallpaper = _scene(61)
    old, new = wallpaper.copy(), wallpaper.copy()
    icons = _scene(82, 128)
    for y in (60, 200):
        for x in (30, 210):
            old[y:y + 128, x:x + 128] = icons
            new[y:y + 128, x + 5:x + 133] = icons
    # Candidate follows the moving foreground instead of stationary wallpaper.
    proposed = cv2.warpAffine(new, np.float32([[1, 0, -5], [0, 1, 0]]), new.shape[::-1])
    assert _verify(old, proposed) is None


@pytest.mark.parametrize('shift', [2, 5, 12])
def test_small_stationary_textured_layer_vetoes_majority_motion(shift):
    old = _scene()
    new = cv2.warpAffine(old, np.float32([[1, 0, -shift], [0, 1, 0]]), old.shape[::-1])
    # Only ~10% is fixed, but its independently measured motion disagrees.
    new[96:224, 96:224] = old[96:224, 96:224]
    aligned = cv2.warpAffine(new, np.float32([[1, 0, shift], [0, 1, 0]]), old.shape[::-1])
    assert _verify(old, aligned) is None


def test_periodic_ambiguity_and_blank_have_no_evidence():
    yy, xx = np.indices((384, 384))
    periodic = ((xx % 12 < 5) ^ (yy % 12 < 5)).astype(np.float32) * 100
    assert _verify(periodic, periodic + 30) is None
    assert _verify(np.zeros((384, 384), np.uint8), np.ones((384, 384), np.uint8)) is None


def test_unknown_pixels_do_not_vote():
    old, new = _scene(), _scene(23)
    seen = np.zeros(old.shape, bool)
    seen[150:180, 150:180] = True
    new[seen] = old[seen]
    assert verify_photometric_overlap(old, seen, new) is None


@pytest.mark.parametrize('capture,offset', [
    ('dad034dbd4c44eb9a7dccf30b306c97d', 115),
    ('df7856b036f448508e82278c88d144ac', 147),
])
def test_local_diagnostic_pairs_when_available(capture, offset):
    root = Path(os.environ.get('APPDATA', '')) / 'gamepilot/nav-maps/diagnostics/default' / capture
    if not (root / 'reference.png').is_file() or not (root / 'current.png').is_file():
        pytest.skip('Private diagnostic captures are not portable test fixtures')
    old = cv2.imread(str(root / 'reference.png'), cv2.IMREAD_GRAYSCALE)
    new = cv2.imread(str(root / 'current.png'), cv2.IMREAD_GRAYSCALE)
    assert _verify(old[:, offset:], new[:, :-offset]) is not None
    for wrong in (-2, 2):
        assert _verify(old[:, offset + wrong:], new[:, :-offset - wrong]) is None
