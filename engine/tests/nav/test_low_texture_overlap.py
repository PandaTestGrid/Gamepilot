"""Native low-contrast terrain must prove two axes, uniqueness and rigidity."""
from __future__ import annotations

import os
from pathlib import Path

import cv2
import numpy as np
import pytest

from gamepilot.nav.canvas import Canvas
from gamepilot.nav.low_texture_overlap import verify_low_texture_overlap
from gamepilot.nav.registration import register


def terrain() -> np.ndarray:
    noise = np.random.default_rng(734).normal(0, 1, (400, 600)).astype(np.float32)
    smooth = cv2.GaussianBlur(noise, (0, 0), 1)
    return np.clip(30 + smooth * 7, 0, 255).astype(np.uint8)


def test_dark_terrain_registers_without_lowering_regular_texture_threshold(monkeypatch):
    world = terrain()
    old, new = world[:300, :400], world[21:321, 37:437]
    assert old.std() < 3
    canvas = Canvas()
    canvas.place(cv2.cvtColor(old, cv2.COLOR_GRAY2BGR), (0, 0))
    result = register(canvas, new, (0, 0))
    assert result is not None
    assert (result.x, result.y) == (37, 21)
    # Demonstrate this regression needs independent weak-terrain evidence;
    # no blanket threshold change is responsible for its recovery.
    monkeypatch.setattr('gamepilot.nav.low_texture_overlap.verify_low_texture_overlap', lambda *args: None)
    assert register(canvas, new, (0, 0)) is None


def test_repeated_terrain_register_does_not_use_prediction_to_break_tie():
    tile = terrain()[:100, :100]
    world = np.tile(tile, (5, 6))
    canvas = Canvas()
    canvas.place(cv2.cvtColor(world[:300, :400], cv2.COLOR_GRAY2BGR), (0, 0))
    assert register(canvas, world[21:321, 37:437], (37, 21)) is None


def test_native_correct_pose_passes_but_wrong_axis_fails():
    old = terrain()[:300, :400]
    seen = np.ones_like(old, dtype=bool)
    assert verify_low_texture_overlap(old, seen, old.copy()) is not None
    assert verify_low_texture_overlap(old, seen, np.roll(old, 2, axis=1)) is None


@pytest.mark.parametrize('kind', ['blank', 'aperture', 'repeated-road', 'animation'])
def test_unsafe_evidence_is_rejected(kind):
    old = terrain()[:300, :400]
    if kind == 'blank':
        old[:] = 30
    elif kind == 'aperture':
        old = np.tile((30 + 3 * np.sin(np.arange(400) / 5)).astype(np.uint8), (300, 1))
    elif kind == 'repeated-road':
        y, x = np.indices(old.shape)
        old = (30 + 2 * np.sin(x * np.pi) + 2 * np.cos(y * np.pi)).astype(np.uint8)
    new = old.copy()
    if kind == 'animation':
        new[90:210, 100:300] = np.roll(new[90:210, 100:300], 3, axis=1)
    assert verify_low_texture_overlap(old, np.ones_like(old, dtype=bool), new) is None


@pytest.mark.skipif(not os.environ.get('GAMEPILOT_NAV_DIAGNOSTICS'), reason='optional local captures')
def test_local_saved_capture_replay():
    root = Path(os.environ['GAMEPILOT_NAV_DIAGNOSTICS'])
    latest = root / '229e2d17c2a043afa9152d3978bd478f'
    previous = root / 'f7db1bb7bf0247499ecd22d16812c051'
    # Latest saved pair crosses a scene transition, not a map translation.
    canvas = Canvas()
    canvas.place(cv2.imread(str(latest / 'reference.png')), (0, 0))
    current = cv2.imread(str(latest / 'current.png'), cv2.IMREAD_GRAYSCALE)
    assert register(canvas, current, (0, 0)) is None
    # The old ROI includes fixed screen chrome. Diagnose the native terrain
    # separately; this is an explicit replay crop, not a production fixed mask.
    old = cv2.imread(str(previous / 'reference.png'))[:, :870]
    current = cv2.imread(str(previous / 'current.png'), cv2.IMREAD_GRAYSCALE)[:, :870]
    canvas = Canvas()
    canvas.place(old, (0, 0))
    result = register(canvas, current, (0, 0))
    assert result is not None
    assert (result.x, result.y) == (30, 344)


def test_unknown_coverage_cannot_vote():
    old = terrain()[:300, :400]
    mask = np.zeros_like(old, dtype=bool)
    mask[100:160, 150:230] = True
    assert verify_low_texture_overlap(old, mask, old) is None
