"""Waiting-only stretch proof; private native evidence is explicitly opt-in."""

from __future__ import annotations

import os
from pathlib import Path

import cv2
import numpy as np
import pytest

from gamepilot.nav.scroll_deformation import is_scroll_deformation


def _page(seed: int = 4) -> np.ndarray:
    rng = np.random.default_rng(seed)
    page = np.full((700, 607), 248, np.uint8)
    for row in range(12):
        y = row * 57 + 20
        cv2.rectangle(page, (0, y + 24), (606, y + 30), 232, -1)
        text = "".join(str(v) for v in rng.integers(0, 10, 10))
        cv2.putText(page, text, (15, y), cv2.FONT_HERSHEY_SIMPLEX, 0.65, 20, 2)
        cv2.circle(page, (430 + int(rng.integers(0, 90)), y), int(rng.integers(3, 10)), 90, 2)
        # Unique native detail across the width: simple circles alone do not
        # produce portable ORB correspondences across supported OpenCV versions.
        right_text = "".join(str(v) for v in rng.integers(0, 10, 7))
        cv2.putText(page, right_text, (340, y + 20), cv2.FONT_HERSHEY_SIMPLEX, 0.65, 45, 2)
    return page


def _stretch(page: np.ndarray, sy: float = 1.018, dy: float = -30) -> np.ndarray:
    return cv2.warpAffine(page, np.float32([[1, 0, 0], [0, sy, dy]]), page.shape[::-1], borderValue=248)


@pytest.mark.parametrize("sy,dy", [(1.018, -30), (0.982, 22), (1.006, -7)])
def test_distributed_vertical_stretch_waits_without_mutation(sy, dy):
    a = _page()
    b = _stretch(a, sy, dy)
    original_a, original_b = a.copy(), b.copy()
    assert is_scroll_deformation(a, b) is True
    np.testing.assert_array_equal(a, original_a)
    np.testing.assert_array_equal(b, original_b)


def test_cropped_distributed_page_stretch_waits():
    # Same native crop used by the stitcher failure-path recovery regression.
    a = _page()[:600]
    b = _stretch(a)
    assert is_scroll_deformation(a, b)


def test_unrelated_and_shared_header_reject():
    a = _page()
    unrelated = _stretch(_page(90))
    assert not is_scroll_deformation(a, unrelated)
    header = _page(90)
    header[:170] = a[:170]
    assert not is_scroll_deformation(a, _stretch(header))


def test_repeated_aliases_reject():
    a = np.full((700, 607), 248, np.uint8)
    for y in range(20, 700, 45):
        cv2.putText(a, "identical row", (25, y), cv2.FONT_HERSHEY_SIMPLEX, 0.65, 30, 2)
    assert not is_scroll_deformation(a, _stretch(a))


def test_plain_translation_identity_horizontal_scale_and_rotation_reject():
    a = _page()
    assert not is_scroll_deformation(a, a)
    assert not is_scroll_deformation(a, _stretch(a, 1, -18))
    horizontal = cv2.warpAffine(a, np.float32([[1.018, 0, -4], [0, 1, 0]]), a.shape[::-1])
    assert not is_scroll_deformation(a, horizontal)
    rotated = cv2.warpAffine(a, cv2.getRotationMatrix2D((300, 350), 1, 1), a.shape[::-1])
    assert not is_scroll_deformation(a, rotated)


def test_native_agreement_rejects_local_changed_content():
    a = _page()
    changed = a.copy()
    changed[180:340] = _page(95)[180:340]
    assert not is_scroll_deformation(a, _stretch(changed))


@pytest.mark.parametrize("image", [np.zeros((40, 40), np.uint8), np.zeros((700, 607), np.uint8)])
def test_unsupported_or_unobservable_images_reject(image):
    assert not is_scroll_deformation(image, image)
    assert not is_scroll_deformation(image.astype(np.float32), image.astype(np.float32))


def test_oversized_input_rejects_before_feature_extraction(monkeypatch):
    def forbidden(*args, **kwargs):
        pytest.fail("oversized input must not enter ORB")

    monkeypatch.setattr(cv2, "ORB_create", forbidden)
    a = np.zeros((2049, 100), np.uint8)
    assert not is_scroll_deformation(a, a)


def test_private_fef_native_stretch_waits():
    raw = os.environ.get("GAMEPILOT_STRETCH_DIAGNOSTIC")
    if not raw:
        pytest.skip("set GAMEPILOT_STRETCH_DIAGNOSTIC to opt into private native evidence")
    root = Path(raw)
    reference = cv2.imread(str(root / "reference.png"), cv2.IMREAD_GRAYSCALE)
    current = cv2.imread(str(root / "current.png"), cv2.IMREAD_GRAYSCALE)
    final = cv2.imread(str(root / "trace" / "15-699.png"), cv2.IMREAD_GRAYSCALE)
    assert reference is not None and current is not None and final is not None
    assert is_scroll_deformation(reference, current)
    assert is_scroll_deformation(reference, final)
    # The native screen changes over the trace: only proven frames may wait.
    late = [
        cv2.imread(str(root / "trace" / f), cv2.IMREAD_GRAYSCALE)
        for f in (
            "08-691.png",
            "09-692.png",
            "10-693.png",
            "11-695.png",
            "12-696.png",
            "13-697.png",
            "14-698.png",
            "15-699.png",
        )
    ]
    assert all(frame is not None for frame in late)
    assert sum(is_scroll_deformation(reference, frame) for frame in late) >= 4
