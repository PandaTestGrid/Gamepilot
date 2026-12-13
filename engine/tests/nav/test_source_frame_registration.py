"""Immutable source fallback obeys the same native translation contract."""
import cv2
import numpy as np

from gamepilot.nav.source_frame_registration import register_source_frame


def test_source_frame_registration_preserves_signed_global_origin():
    scene = np.random.default_rng(531).integers(0, 256, (240, 320, 3), np.uint8)
    source = scene[30:210, 70:290]
    current = scene[30:210, 40:260]
    # A reference already has a negative world origin; only evidence is local.
    alignment, diagnostic = register_source_frame(source, cv2.cvtColor(current, cv2.COLOR_BGR2GRAY),
                                                  (-90, 15), (-120, 15))
    assert alignment is not None
    assert (alignment.x, alignment.y) == (-120, 15)
    assert diagnostic['stage'] == 'accepted'


def test_source_frame_registration_rejects_unrelated_pixels():
    rng = np.random.default_rng(532)
    source = rng.integers(0, 256, (180, 220, 3), np.uint8)
    current = rng.integers(0, 256, (180, 220), np.uint8)
    alignment, _ = register_source_frame(source, current, (0, 0), (0, 0))
    assert alignment is None
