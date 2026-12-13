"""Noisy zero-motion shortcuts require unique native and canvas evidence."""
import cv2
import numpy as np

from gamepilot.nav import stitcher as module
from gamepilot.nav.canvas import Canvas
from gamepilot.nav.static_alignment import static_alignment
from gamepilot.nav.stitcher import Outcome, Stitcher


def sample():
    image = cv2.GaussianBlur(np.random.default_rng(81).integers(30, 220, (192, 220, 3), np.uint8), (0, 0), .7)
    noise = np.random.default_rng(82).integers(-1, 2, image.shape, np.int16)
    noisy = np.clip(image.astype(np.int16) + noise, 0, 255).astype(np.uint8)
    return image, noisy


def test_noisy_static_is_unchanged_without_source_or_canvas_mutation(monkeypatch):
    old, new = sample()
    target = Stitcher()
    assert target.feed(old) is Outcome.PLACED
    anchors, records, reference = target._source_anchors, target._canvas_sources.records, target.last_reference
    def forbidden(*args, **kwargs):
        raise AssertionError('Zero native motion already has strict two-reference proof')
    monkeypatch.setattr(module, 'estimate_pose', forbidden)
    monkeypatch.setattr(module, 'register', forbidden)
    assert target.feed(new) is Outcome.UNCHANGED
    assert target.last_diagnostic['static_fast_path']
    assert target._source_anchors is anchors and target._canvas_sources.records is records
    assert target.last_reference is reference
    assert np.array_equal(target.image(), old)


def test_integer_movement_unrelated_body_and_periodic_content_reject():
    old, _ = sample()
    canvas = Canvas()
    canvas.place(old, (0, 0))
    moved = np.roll(old, 1, axis=0)
    assert not static_alignment(canvas, old, moved, (0, 0))
    different = old.copy()
    different[50:] = np.random.default_rng(9).integers(0, 256, different[50:].shape, np.uint8)
    assert not static_alignment(canvas, old, different, (0, 0))
    tile = np.random.default_rng(1).integers(0, 256, (16, 20, 3), np.uint8)
    periodic = np.tile(tile, (12, 11, 1))
    canvas = Canvas()
    canvas.place(periodic, (0, 0))
    assert not static_alignment(canvas, periodic, periodic, (0, 0))


def test_canvas_disagreement_cannot_be_hidden_by_matching_latest_reference():
    old, noisy = sample()
    canvas = Canvas()
    canvas.place(np.random.default_rng(6).integers(0, 256, old.shape, np.uint8), (0, 0))
    assert not static_alignment(canvas, old, noisy, (0, 0))
