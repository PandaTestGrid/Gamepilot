"""Low contrast after bootstrap must reach native registration, not an edge gate."""
import numpy as np

from gamepilot.nav import stitcher as module
from gamepilot.nav.stitcher import Outcome, Stitcher


def test_low_contrast_frame_uses_existing_reference(monkeypatch):
    world = np.random.default_rng(21).integers(0, 255, (100, 160, 3), dtype=np.uint8)
    target = Stitcher()
    assert target.feed(world[:, :100]) is Outcome.PLACED
    # Existing canvas registration, not a standalone edge quota, establishes pose.
    monkeypatch.setattr(module, 'observable_content', lambda _: False)
    assert target.feed(world[:, 20:120]) is Outcome.PLACED
    assert target.frame_rect[:2] == (20, 0)


def test_uniform_frame_still_waits_after_bootstrap():
    target = Stitcher()
    world = np.random.default_rng(21).integers(0, 255, (100, 100, 3), dtype=np.uint8)
    assert target.feed(world) is Outcome.PLACED
    assert target.feed(np.full_like(world, 30)) is Outcome.WAITING
    assert target.placed == 1
