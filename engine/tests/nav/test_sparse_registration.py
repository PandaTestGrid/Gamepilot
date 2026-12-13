"""Sparse screenshot content is evidence; shared blank background is not."""
from __future__ import annotations

import cv2
import numpy as np
import pytest

from gamepilot.nav.canvas import Canvas
from gamepilot.nav.registration import register, to_gray, verify_overlap
from gamepilot.nav.stitcher import Outcome, Stitcher


def sparse_page(kind: str) -> np.ndarray:
    page = np.full((1000, 640, 3), 255, np.uint8)
    if kind == "text":
        cv2.putText(page, "Unique news 726", (210, 340), cv2.FONT_HERSHEY_SIMPLEX, .55, (25, 25, 25), 1)
        cv2.putText(page, "A short report", (210, 362), cv2.FONT_HERSHEY_SIMPLEX, .5, (70, 70, 70), 1)
    else:
        cv2.rectangle(page, (250, 300), (345, 370), (80, 150, 210), -1)
        cv2.circle(page, (275, 320), 12, (240, 210, 70), -1)
        cv2.fillPoly(page, [np.array([[260, 370], [312, 320], [340, 370]])], (30, 80, 40))
    return page


@pytest.mark.parametrize("kind", ["text", "photo"])
@pytest.mark.parametrize("shift", [(0, 83), (17, 91)])
def test_one_unique_sparse_region_recovers_exact_translation(kind, shift):
    page = sparse_page(kind)
    canvas = Canvas()
    canvas.place(page[:600, :600], (0, 0))
    x, y = shift
    result = register(canvas, to_gray(page[y:y + 600, x:x + 600]), (0, 0))
    assert result is not None
    assert (result.x, result.y) == shift


@pytest.mark.parametrize("kind", ["text", "photo"])
def test_consecutive_sparse_frames_stitch_without_changing_source_pixels(kind):
    page = sparse_page(kind)
    stitcher = Stitcher()
    for top in (0, 53, 106, 159):
        assert stitcher.feed(page[top:top + 600]) is Outcome.PLACED
        assert stitcher.frame_rect == (0, top, 640, 600)
    assert np.array_equal(stitcher.image(), page[:759])


def test_sparse_repeated_icons_cannot_use_prediction_as_proof():
    page = np.full((1000, 600, 3), 255, np.uint8)
    for y in range(100, 1000, 100):
        cv2.circle(page, (300, y), 8, (20, 50, 90), 2)
    canvas = Canvas()
    canvas.place(page[:600], (0, 0))
    assert register(canvas, to_gray(page[53:653]), (0, 53)) is None


def test_sparse_fixed_header_does_not_hide_unrelated_body():
    first = sparse_page("text")[:600].copy()
    other = sparse_page("photo")[:600].copy()
    cv2.putText(first, "Fixed toolbar", (180, 30), cv2.FONT_HERSHEY_SIMPLEX, .6, (20, 20, 20), 1)
    other[:60] = first[:60]
    canvas = Canvas()
    canvas.place(first, (0, 0))
    assert register(canvas, to_gray(other), (0, 0)) is None


def test_sparse_animation_is_not_shared_evidence():
    first = sparse_page("photo")[:600]
    changed = first.copy()
    cv2.rectangle(changed, (250, 300), (345, 370), (180, 50, 70), -1)
    canvas = Canvas()
    canvas.place(first, (0, 0))
    assert register(canvas, to_gray(changed), (0, 0)) is None


def test_local_template_budget_is_bounded(monkeypatch):
    import gamepilot.nav.registration as registration
    page = sparse_page("text")
    canvas = Canvas()
    canvas.place(page[:600], (0, 0))
    original = cv2.matchTemplate
    calls = []

    def counted(image, template, method):
        calls.append((image.shape, template.shape))
        return original(image, template, method)

    monkeypatch.setattr(registration.cv2, "matchTemplate", counted)
    assert register(canvas, to_gray(page[83:683]), (0, 0)) is not None
    assert len(calls) <= 4  # one whole-frame plus at most three content regions
    assert all(max(shape) <= registration.MATCH_MAX_SIDE for shape, _ in calls)


def test_blank_overlap_has_no_votes():
    blank = np.full((600, 600), 255, np.uint8)
    assert verify_overlap(blank, np.ones_like(blank, dtype=bool), blank) is None
    canvas = Canvas()
    canvas.place(cv2.cvtColor(blank, cv2.COLOR_GRAY2BGR), (0, 0))
    assert register(canvas, blank, (0, 80)) is None
