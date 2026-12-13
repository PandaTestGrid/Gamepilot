"""One rejected animation frame must not lock out later observable translations."""
import cv2
import numpy as np
import pytest

from gamepilot.nav.stitcher import Outcome, Stitcher


def world():
    image = np.random.default_rng(521).integers(0, 256, (1000, 640, 3), np.uint8)
    # Make the source structured and repeatable but keep enough nonperiodic
    # native detail that recovery is unambiguous in both map-like directions.
    image = cv2.GaussianBlur(image, (3, 3), .5)
    for row in range(40, 950, 90):
        cv2.putText(image, f'Unique source {row}', (30, row), cv2.FONT_HERSHEY_SIMPLEX,
                    .7, (15, 30, 50), 2)
    return image


@pytest.mark.parametrize('position', [(0, 180), (80, 180), (0, 340)])
def test_rejected_intermediate_animation_preserves_anchor_for_later_valid_frame(position):
    scene = world()
    height, width = 570, 500
    stitcher = Stitcher()
    assert stitcher.feed(scene[:height, :width]) is Outcome.PLACED
    assert stitcher.feed(scene[70:70 + height, :width]) is Outcome.PLACED
    reference = stitcher.last_reference
    original = stitcher.image().copy()
    # A transition that cannot be represented by translation is rejected.
    unrelated = np.random.default_rng(622).integers(0, 256, (height, width, 3), np.uint8)
    assert stitcher.feed(unrelated) is Outcome.UNALIGNED
    assert stitcher.last_reference is reference
    assert np.array_equal(stitcher.image(), original)
    assert stitcher._velocity == (0, 0)
    x, y = position
    assert stitcher.feed(scene[y:y + height, x:x + width]) is Outcome.PLACED
    assert stitcher.frame_rect == (x, y, width, height)
    assert stitcher.error is None and stitcher._failures == 0
    assert np.array_equal(stitcher.image()[:height + 70, :width], original)
