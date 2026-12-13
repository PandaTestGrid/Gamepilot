"""Thin glyph subpixel evidence stays strict and independent of image order."""
from __future__ import annotations

import os
from pathlib import Path

import cv2
import numpy as np
import pytest

from gamepilot.core.image_codec import read_image_file
from gamepilot.nav.registration import to_gray, verify_overlap
from tests.nav.test_registration_thin_text_sequence import thin_settings_page


def shifted(image: np.ndarray, dx: float, dy: float) -> np.ndarray:
    return cv2.warpAffine(image, np.float32([[1, 0, dx], [0, 1, dy]]),
                          (image.shape[1], image.shape[0]), borderMode=cv2.BORDER_REPLICATE)


@pytest.mark.parametrize('phase', [.25, .4, .45, .5, .55, .6, .75])
@pytest.mark.parametrize('axis', [0, 1])
def test_fractional_thin_text_passes_at_nearest_integer_only(phase, axis):
    old = to_gray(thin_settings_page()[:570])
    new = shifted(old, -phase if axis == 1 else 0, -phase if axis == 0 else 0)
    offset = round(phase)
    # Remove the integer displacement before testing the bounded render residual.
    old = old[offset:, :] if axis == 0 else old[:, offset:]
    new = new[:new.shape[0] - offset, :] if axis == 0 else new[:, :new.shape[1] - offset]
    seen = np.ones_like(old, bool)
    assert verify_overlap(old, seen, new) is not None
    assert verify_overlap(new, seen, old) is not None
    # A whole extra integer placement must not be rescued by interpolation.
    for direction in (-1, 1):
        wrong = np.roll(new, direction, axis=axis)
        # Exactly half a pixel has two equally near integer representations;
        # require rejection of errors away from that rounding tie, not the tie.
        if phase == .5 and direction == 1:
            continue
        assert verify_overlap(old, seen, wrong) is None


@pytest.mark.parametrize('phase', [.45, .5, .55])
def test_masked_fractional_thin_text_matches_adjacent_crop(phase):
    old = to_gray(thin_settings_page()[:570])
    new = shifted(old, 0, -phase)
    offset = round(phase)
    old, new = old[offset:], new[:new.shape[0] - offset]
    crop = verify_overlap(old, np.ones_like(old, bool), new)
    masked_old = np.zeros((old.shape[0] + 53, old.shape[1]), np.uint8)
    masked_new = np.zeros_like(masked_old)
    seen = np.zeros_like(masked_old, bool)
    masked_old[53:], masked_new[53:], seen[53:] = old, new, True
    assert crop is not None
    assert verify_overlap(masked_old, seen, masked_new) == pytest.approx(crop)


def test_fractional_correction_does_not_mask_changed_text():
    old = to_gray(thin_settings_page()[:570])
    changed = np.flip(old, axis=1).copy()
    new = shifted(changed, 0, -.45)
    assert verify_overlap(old, np.ones_like(old, bool), new) is None


def test_fractional_correction_does_not_accept_vertical_stretch():
    old = to_gray(thin_settings_page()[:570])
    new = cv2.warpAffine(old, np.float32([[1, 0, .15], [0, 1.02, -5]]),
                         (old.shape[1], old.shape[0]), borderMode=cv2.BORDER_REPLICATE)
    for offset in range(-2, 3):
        assert verify_overlap(old, np.ones_like(old, bool), np.roll(new, offset, axis=0)) is None


def test_private_nonrigid_small_scroll_is_not_forced_into_translation():
    root = os.environ.get('GAMEPILOT_REAL_REGISTRATION_FIXTURES')
    if not root:
        pytest.skip('Set GAMEPILOT_REAL_REGISTRATION_FIXTURES to private diagnostics root')
    directory = Path(root) / 'fef9133cc94149678f088901a259903a'
    old = to_gray(read_image_file(directory / 'reference.png'))
    for name, displacement in [('current.png', 5), ('trace/15-699.png', 22)]:
        new = to_gray(read_image_file(directory / name))
        # Different native bands move by different amounts even in the final
        # frame. A plausible median displacement is not coherent overlap proof.
        a, b = old[displacement:], new[:-displacement]
        assert verify_overlap(a, np.ones_like(a, bool), b) is None
