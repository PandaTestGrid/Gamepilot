"""Odd optimal DFT extents must not introduce half-pixel world-origin bias."""
import cv2
import numpy as np

from gamepilot.nav.phase_measurement import phase_correlate


def test_odd_optimal_dft_zero_and_integer_motion_have_correct_origin():
    old = np.random.default_rng(21).integers(0, 256, (192, 220), np.uint8)
    assert cv2.getOptimalDFTSize(old.shape[1]) % 2 == 1
    shift, response = phase_correlate(old, old)
    assert max(map(abs, shift)) < .001 and response > .99
    moved = cv2.warpAffine(old, np.float32([[1, 0, 0], [0, 1, 1]]), (220, 192))
    shift, response = phase_correlate(old, moved)
    assert abs(shift[0]) < .05 and abs(shift[1] - 1) < .05 and response > .8


def test_subpixel_phase_and_input_pixels_are_preserved():
    old = np.random.default_rng(22).integers(0, 256, (192, 220), np.uint8)
    before = old.copy()
    moved = cv2.warpAffine(old, np.float32([[1, 0, .2], [0, 1, .2]]), (220, 192), borderMode=cv2.BORDER_REPLICATE)
    shift, response = phase_correlate(old, moved)
    assert max(abs(value - .2) for value in shift) < .12 and response > .8
    assert np.array_equal(before, old)
