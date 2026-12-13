"""Continuation applies ambiguity, coverage and verification gates before writing."""

import numpy as np

from gamepilot.nav import stitcher as module
from gamepilot.nav.stitcher import Outcome, Stitcher


def test_ambiguous_global_seed_never_chooses_near_origin():
    patch = np.random.default_rng(3).integers(0, 256, (120, 160, 3), dtype=np.uint8)
    image = np.zeros((200, 600, 3), np.uint8)
    image[40:160, 20:180] = patch
    image[40:160, 400:560] = patch
    stitcher = Stitcher()
    stitcher.seed(image, np.ones(image.shape[:2], bool))
    assert stitcher.feed(patch) is Outcome.UNALIGNED
    np.testing.assert_array_equal(stitcher.image(), image)


def test_first_frame_honors_user_overlap_setting():
    world = np.random.default_rng(4).integers(0, 256, (200, 300, 3), dtype=np.uint8)
    stitcher = Stitcher()
    stitcher.seed(world[:, 100:], np.ones((200, 200), bool))
    stitcher.min_overlap = .9
    assert stitcher.feed(world[20:180, 20:220]) is Outcome.UNALIGNED
    assert stitcher.placed == 0
    stitcher.min_overlap = .5
    assert stitcher.feed(world[20:180, 20:220]) is Outcome.PLACED


def test_proposal_without_native_verification_cannot_write(monkeypatch):
    image = np.random.default_rng(2).integers(0, 256, (120, 160, 3), dtype=np.uint8)
    stitcher = Stitcher()
    stitcher.seed(image, np.ones(image.shape[:2], bool))
    monkeypatch.setattr(module, "verify_overlap", lambda *_: None)
    assert stitcher.feed(image) is Outcome.UNALIGNED
    assert stitcher.frame_rect is None
    np.testing.assert_array_equal(stitcher.image(), image)
