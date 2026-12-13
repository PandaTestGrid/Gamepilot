"""Rejecting a frame cannot keep the next search on stale extrapolated motion."""
from __future__ import annotations

from types import SimpleNamespace

import numpy as np

from gamepilot.nav import stitcher
from gamepilot.nav.stitcher import Outcome, Stitcher

from .test_scan import world_texture


def test_failed_alignment_discards_velocity_but_retains_last_accepted_pixels(monkeypatch):
    scene = world_texture(200, 100)
    target = Stitcher()
    target.feed(scene[:, :100])
    assert target.feed(scene[:, 20:120]) is Outcome.PLACED
    before = target.image()
    predictions = []

    def reject(canvas, gray, predicted, **kwargs):
        predictions.append(predicted)
        return None

    # Force the intended alignment-failure branch rather than bypassing the
    # injected register failure with independent native/source proof.
    monkeypatch.setattr(stitcher, 'exact_native_position', lambda *args: None)
    monkeypatch.setattr(stitcher, 'estimate_pose', lambda *args: SimpleNamespace(status='insufficient', hypotheses=()))
    monkeypatch.setattr(stitcher, 'register', reject)
    assert target.feed(scene[:, 30:130]) is Outcome.UNALIGNED
    assert target.feed(scene[:, 40:140]) is Outcome.UNALIGNED
    assert predictions == [(40, 0), (20, 0)]
    np.testing.assert_array_equal(target.image(), before)
    monkeypatch.setattr(stitcher, 'register', lambda *args, **kwargs: SimpleNamespace(x=40, y=0))
    assert target.feed(scene[:, 40:140]) is Outcome.PLACED
    np.testing.assert_array_equal(target.image(), scene[:, :140])
