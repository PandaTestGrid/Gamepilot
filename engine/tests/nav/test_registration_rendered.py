"""Translation regressions with render phase, compression and animated labels.

The private screenshot pair is opt-in and never copied into the repository.
"""
from __future__ import annotations

import os
from pathlib import Path

import cv2
import numpy as np
import pytest

from gamepilot.nav.canvas import Canvas
from gamepilot.nav.registration import register, to_gray, verify_overlap
from gamepilot.nav.stitcher import Outcome, Stitcher


def map_scene(noise_sigma: float = 2) -> np.ndarray:
    rng = np.random.default_rng(124)
    scene = np.full((1400, 2100, 3), 110, np.uint8)
    # Structured, densely textured city blocks with unique roofs/trees/roads.
    for _ in range(600):
        x, y = rng.integers([0, 0], [2100, 1400])
        w, h = rng.integers(10, 65, 2)
        color = tuple(int(v) for v in rng.integers(35, 220, 3))
        cv2.rectangle(scene, (x, y), (x + w, y + h), color, -1)
        cv2.line(scene, (x + 2, y + 2), (x + w, y + h), (55, 60, 65), 2)
        cv2.circle(scene, (x + w, y + h), 6, (45, 75, 50), -1)
    noise = rng.normal(0, noise_sigma, scene.shape)
    return np.clip(scene.astype(float) + noise, 0, 255).astype(np.uint8)


def rendered(frame: np.ndarray) -> np.ndarray:
    frame = cv2.warpAffine(frame, np.float32([[1, 0, .12], [0, 1, .2]]),
                           (frame.shape[1], frame.shape[0]), borderMode=cv2.BORDER_REPLICATE)
    ok, encoded = cv2.imencode('.jpg', frame, [cv2.IMWRITE_JPEG_QUALITY, 91])
    assert ok
    frame = cv2.imdecode(encoded, cv2.IMREAD_COLOR)
    cv2.rectangle(frame, (350, 280), (375, 298), (35, 45, 80), -1)
    return frame


@pytest.mark.parametrize('shift', [(-232, -241), (232, 241), (-232, 241), (232, -241),
                                   (110, 270), (-110, -270), (500, 20), (-500, -20)])
def test_rendered_map_arbitrary_directions_and_beyond_prediction_window(shift):
    scene = map_scene()
    x, y = shift
    origin = (600, 350)
    reference = scene[350:759, 600:1362]
    current = rendered(scene[350 + y:759 + y, 600 + x:1362 + x])
    canvas = Canvas()
    canvas.place(reference, origin)
    diagnostic = {}
    alignment = register(canvas, to_gray(current), origin, diagnostic=diagnostic)
    assert alignment is not None, diagnostic
    assert (alignment.x, alignment.y) == (600 + x, 350 + y)
    assert alignment.score >= .9


def test_render_tolerance_does_not_accept_wrong_integer_alignment():
    image = to_gray(map_scene()[:409, :762])
    changed = to_gray(rendered(cv2.cvtColor(image, cv2.COLOR_GRAY2BGR)))
    seen = np.ones_like(image, dtype=bool)
    assert verify_overlap(image, seen, changed) is not None
    for dx, dy in [(1, 0), (0, 1), (2, 0), (0, -2)]:
        wrong = np.roll(changed, (dy, dx), axis=(0, 1))
        assert verify_overlap(image, seen, wrong) is None


def test_heavy_pixel_noise_compression_is_not_forced_into_alignment():
    # Independent high-frequency sensor/static noise is not a stable map landmark.
    # Compression plus resampling can destroy it; retaining rejection is safer
    # than weakening dense-cell consensus to make this artificial case pass.
    image = to_gray(map_scene(noise_sigma=8)[:409, :762])
    changed = to_gray(rendered(cv2.cvtColor(image, cv2.COLOR_GRAY2BGR)))
    assert verify_overlap(image, np.ones_like(image, dtype=bool), changed) is None


def test_private_real_failure_pair():
    root = os.environ.get('GAMEPILOT_REAL_REGISTRATION_FIXTURE')
    if not root:
        pytest.skip('Set GAMEPILOT_REAL_REGISTRATION_FIXTURE to private diagnostic directory')
    root = Path(root)
    reference = cv2.imread(str(root / 'reference.png'))
    current = cv2.imread(str(root / 'current.png'))
    assert reference is not None and current is not None
    canvas = Canvas()
    canvas.place(reference, (-247, -18))
    evidence = {}
    result = register(canvas, to_gray(current), (-247, -18), diagnostic=evidence)
    assert result is not None, evidence
    assert (result.x, result.y) == (-479, -259)
    assert result.score > .95
    assert result.overlap == pytest.approx(530 * 168 / (762 * 409))
    stitcher = Stitcher()
    assert stitcher.feed(reference) is Outcome.PLACED
    assert stitcher.feed(current) is Outcome.PLACED
    assert stitcher.frame_rect == (-232, -241, 762, 409)
