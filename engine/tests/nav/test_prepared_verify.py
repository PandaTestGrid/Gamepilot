"""Prepared strict-cell evidence must return exactly the ordinary verifier result."""
import os
from pathlib import Path

import cv2
import numpy as np
import pytest

from gamepilot.nav.prepared_verify import PreparedVerifier
from gamepilot.nav.registration import to_gray, verify_overlap

from .source_pose_fixtures import header_animation_frames, repeated_row_frames
from .test_registration_thin_text_sequence import thin_settings_page
from .test_scan_large_roi_static_stream import _static_variants


def assert_equivalent(old, seen, variants):
    prepared = PreparedVerifier(old, seen)
    for current in variants:
        assert prepared.verify(current) == verify_overlap(old, seen, current)


def test_public_static_variants_are_bit_identical():
    variants = [to_gray(image) for image in _static_variants(False)]
    assert_equivalent(variants[0], np.ones_like(variants[0], bool), variants)


def test_masks_phase_wrong_integer_periodic_and_header_are_bit_identical():
    gray = to_gray(thin_settings_page()[:570])
    shifted = cv2.warpAffine(gray, np.float32([[1, 0, .17], [0, 1, -.29]]),
                             (gray.shape[1], gray.shape[0]), borderMode=cv2.BORDER_REPLICATE)
    for mask in (np.ones_like(gray, bool), np.indices(gray.shape).sum(axis=0) % 11 != 0,
                 np.zeros_like(gray, bool)):
        assert_equivalent(gray, mask, [gray.copy(), shifted, np.roll(gray, 1, axis=0), np.full_like(gray, 250)])
    rows = list(repeated_row_frames(unique=False, varying_phase=False))
    a, b = to_gray(rows[0][2]), to_gray(rows[1][2])
    assert_equivalent(a, np.ones_like(a, bool), [a, b])
    frames = list(header_animation_frames(unrelated=True, varying_phase=False))
    a, b = to_gray(frames[0][2]), to_gray(frames[1][2])
    assert_equivalent(a, np.ones_like(a, bool), [a, b])


def test_reference_and_coverage_are_owned_snapshots():
    gray = to_gray(thin_settings_page()[:570])
    original = gray.copy()
    mask = np.ones_like(gray, bool)
    prepared = PreparedVerifier(gray, mask)
    gray[:] = 0
    mask[:] = False
    assert prepared.verify(original) == verify_overlap(original, np.ones_like(mask), original)
    assert not prepared._old.flags.writeable and not prepared._seen.flags.writeable


def test_private_large_native_static_pair_is_bit_identical():
    root = os.environ.get('GAMEPILOT_REAL_REGISTRATION_FIXTURES')
    if not root:
        pytest.skip('Set GAMEPILOT_REAL_REGISTRATION_FIXTURES to private diagnostics root')
    directory = Path(root) / '77dd43212bf14d7a907a567183704134' / 'trace'
    def load(name):
        return to_gray(cv2.imdecode(np.fromfile(directory / name, np.uint8), cv2.IMREAD_COLOR))
    a, b = load('00-2157.png'), load('01-2160.png')
    assert_equivalent(a, np.ones_like(a, bool), [a, b, load('08-2514.png')])
