"""Content invalidation follows first-write pixels, not viewport movement."""
import numpy as np
import pytest

from gamepilot.nav.canvas import Canvas
from gamepilot.nav.stitcher import Outcome, Stitcher


def test_revisit_retains_content_revision_but_placement_revision_advances():
    canvas = Canvas()
    assert canvas.content_revision == canvas.revision == 0
    frame = np.full((40, 60, 3), 27, np.uint8)
    canvas.place(frame, (0, 0))
    assert canvas.content_revision == canvas.revision == 1
    before = canvas.image()
    canvas.place(np.full((20, 30, 3), 99, np.uint8), (10, 10))
    assert canvas.content_revision == 1 and canvas.revision == 2
    np.testing.assert_array_equal(canvas.image(), before)
    canvas.place(frame, (30, 0))
    assert canvas.content_revision == 2 and canvas.revision == 3


def test_filling_seed_hole_changes_content_without_changing_dimensions():
    canvas = Canvas()
    image = np.zeros((40, 60, 3), np.uint8)
    seen = np.ones((40, 60), bool)
    seen[10:20, 20:30] = False
    canvas.seed(image, seen)
    assert canvas.content_revision == 1
    canvas.place(np.zeros((10, 10, 3), np.uint8), (20, 10))
    assert canvas.size == (60, 40)
    assert canvas.content_revision == 2
    assert canvas.coverage().all()
    canvas.place(image, (0, 0))
    assert canvas.content_revision == 2 and canvas.revision == 3


def test_invalid_seed_does_not_invalidate_content():
    canvas = Canvas()
    with pytest.raises(ValueError):
        canvas.seed(np.zeros((20, 20, 3), np.uint8), np.zeros((20, 20), bool))
    assert canvas.content_revision == canvas.revision == 0


def test_stitcher_relocalization_updates_pose_without_content_invalidation():
    scene = np.random.default_rng(931).integers(0, 256, (160, 800, 3), np.uint8)
    target = Stitcher()
    target.seed(scene, np.ones(scene.shape[:2], bool))
    assert target.content_revision == 1
    assert target.feed(scene[:, 500:700]) is Outcome.PLACED
    assert target.content_revision == 1
    assert target.feed(scene[:, 50:250]) is Outcome.PLACED
    assert target.frame_rect == (50, 0, 200, 160)
    assert target.placed == 2 and target.content_revision == 1
