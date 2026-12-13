"""Foreground native motion does not authorize conflicting detailed layers."""

import os
from pathlib import Path

import cv2
import numpy as np
import pytest

from gamepilot.nav.moving_content_overlap import verify_moving_content_overlap


def _scene():
    rng = np.random.default_rng(62)
    a = np.full((512, 640), 120, np.uint8)
    for x, y in [(60, 60), (280, 60), (480, 340), (50, 340)]:
        patch = rng.integers(25, 230, (90, 90), np.uint8)
        a[y:y + 90, x:x + 90] = cv2.GaussianBlur(patch, (3, 3), .6)
    return a


def _verify(a, b):
    return verify_moving_content_overlap(a, np.ones(a.shape, bool), b)


@pytest.mark.parametrize('dx,dy', [(.25, 0), (-.25, 0), (0, .25), (0, -.25), (.25, -.25), (0, 0)])
def test_native_phase_over_changing_smooth_backdrop(dx, dy):
    a = _scene()
    b = cv2.warpAffine(a, np.float32([[1, 0, dx], [0, 1, dy]]), a.shape[::-1])
    yy, xx = np.indices(a.shape)
    b = np.clip(b.astype(float) + 20 + 10 * np.sin(xx / 90) + yy * .01, 0, 255).astype(np.uint8)
    assert _verify(a, b) is not None


@pytest.mark.parametrize('dx,dy', [(1, 0), (-1, 0), (0, 1), (0, -1)])
def test_wrong_integer(dx, dy):
    a = _scene()
    b = cv2.warpAffine(a, np.float32([[1, 0, dx], [0, 1, dy]]), a.shape[::-1])
    assert _verify(a, b) is None


@pytest.mark.parametrize('scale', [.98, 1.005, 1.02])
def test_scaling_is_not_translation(scale):
    a = _scene()
    b = cv2.warpAffine(a, cv2.getRotationMatrix2D((320, 256), 0, scale), a.shape[::-1])
    assert _verify(a, b) is None


def test_contradictory_textured_layer_unrelated_blur_periodic():
    a = _scene()
    b = a.copy()
    b[340:430, 480:570] = np.roll(a[340:430, 480:570], 4, axis=1)
    assert _verify(a, b) is None
    assert _verify(a, np.random.default_rng(3).integers(0, 255, a.shape, np.uint8)) is None
    assert _verify(a, cv2.GaussianBlur(a, (0, 0), 1)) is None
    yy, xx = np.indices(a.shape)
    periodic = (((xx % 12 < 5) ^ (yy % 12 < 5)) * 150).astype(np.uint8)
    assert _verify(periodic, periodic) is None


@pytest.mark.parametrize('shift', [2, 5, 12])
def test_ten_percent_fixed_textured_layer_is_not_ignored(shift):
    rng = np.random.default_rng(41)
    a = rng.integers(30, 220, (384, 384), np.uint8)
    a = cv2.GaussianBlur(a, (3, 3), .6)
    b = cv2.warpAffine(a, np.float32([[1, 0, -shift], [0, 1, 0]]), a.shape[::-1])
    b[96:224, 96:224] = a[96:224, 96:224]
    aligned = cv2.warpAffine(b, np.float32([[1, 0, shift], [0, 1, 0]]), a.shape[::-1])
    assert _verify(a, aligned) is None


@pytest.mark.parametrize('first,second,offset', [
    ('07-1797.png', '08-1798.png', -85),
    ('12-1803.png', '13-1804.png', 15),
])
def test_actual_horizontal_content_pair_when_available(first, second, offset):
    root = (Path(os.environ.get('APPDATA', '')) / 'gamepilot/nav-maps/diagnostics/default'
            / 'f4429c2ed4ae4467b7d9bd775468dfff/trace')
    if not (root / '08-1798.png').is_file():
        pytest.skip('Private local capture unavailable')
    a = cv2.imread(str(root / first), 0)
    b = cv2.imread(str(root / second), 0)

    def candidate(dx):
        return _verify(a[:, dx:], b[:, :-dx]) if dx > 0 else _verify(a[:, :dx], b[:, -dx:])

    assert candidate(offset) is not None
    for wrong in [-1, 1]:
        assert candidate(offset + wrong) is None


def test_high_frequency_background_cannot_disappear_behind_surviving_icons():
    rng = np.random.default_rng(14)
    a = np.clip(_scene().astype(float) + rng.normal(0, 8, (512, 640)), 0, 255).astype(np.uint8)
    shifted = cv2.warpAffine(a, np.float32([[1, 0, .12], [0, 1, .2]]), a.shape[::-1],
                            borderMode=cv2.BORDER_REPLICATE)
    ok, encoded = cv2.imencode('.jpg', shifted, [cv2.IMWRITE_JPEG_QUALITY, 91])
    assert ok
    b = cv2.imdecode(encoded, cv2.IMREAD_GRAYSCALE)
    assert _verify(a, b) is None
    assert _verify(b, a) is None


def test_oppo_descriptor_localization_is_not_independent_motion():
    root = (Path(os.environ.get('APPDATA', '')) / 'gamepilot/nav-maps/diagnostics/default'
            / '6ee49b4e715b4e42836512101eea589f')
    if not (root / 'current.png').is_file():
        pytest.skip('Private local OPPO capture unavailable')
    a = cv2.cvtColor(cv2.imread(str(root / 'trace/00-20802.png')), cv2.COLOR_BGR2GRAY)
    b = cv2.cvtColor(cv2.imread(str(root / 'trace/08-20822.png')), cv2.COLOR_BGR2GRAY)
    assert _verify(a[:, :-26], b[:, 26:]) is not None
    assert _verify(a[:, :-25], b[:, 25:]) is None
    assert _verify(a[:, :-27], b[:, 27:]) is None
