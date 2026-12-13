"""Masked/full-frame and cropped/adjacent evidence must produce one decision."""
import cv2
import numpy as np
import pytest

from gamepilot.nav.registration import verify_overlap


@pytest.mark.parametrize('phase', [-.25, .25])
def test_sparse_news_render_phase_and_overlap_extent_are_consistent(phase):
    old = np.full((253, 505), 255, np.uint8)
    for row in range(20, 210, 38):
        cv2.putText(old, f'Unique report {row}: city news', (6, row),
                    cv2.FONT_HERSHEY_SIMPLEX, .65, 30, 1, cv2.LINE_AA)
    new = cv2.warpAffine(old, np.float32([[1, 0, 0], [0, 1, phase]]), (505, 253),
                         borderMode=cv2.BORDER_REPLICATE)
    masked_old = np.zeros((612, 505), np.uint8)
    masked_new = np.zeros_like(masked_old)
    seen = np.zeros_like(masked_old, bool)
    masked_old[359:] = old
    masked_new[359:] = new
    seen[359:] = True
    cropped = verify_overlap(old, np.ones_like(old, bool), new)
    full = verify_overlap(masked_old, seen, masked_new)
    assert cropped is not None
    assert full == pytest.approx(cropped)
    # A full-pixel placement mistake must never be called a rendering phase.
    wrong = np.roll(new, 1, axis=0)
    assert verify_overlap(old, np.ones_like(old, bool), wrong) is None
