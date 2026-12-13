"""Smooth native wallpaper must not poison the initial stitching anchor."""
import os
from pathlib import Path

import cv2
import numpy as np
import pytest

from gamepilot.nav.observable_content import observable_content
from gamepilot.nav.registration import to_gray
from gamepilot.nav.stitcher import Outcome, Stitcher


def wallpaper():
    y, x = np.mgrid[:518, :404]
    gray = np.clip(70 + x * .08 + y * .04 + 8 * np.sin(x / 120), 0, 255).astype(np.uint8)
    image = cv2.cvtColor(gray, cv2.COLOR_GRAY2BGR)
    noise = np.random.default_rng(88).normal(0, 1.2, image.shape)
    image = np.clip(image.astype(float) + noise, 0, 255).astype(np.uint8)
    ok, encoded = cv2.imencode('.jpg', image, [cv2.IMWRITE_JPEG_QUALITY, 80])
    assert ok
    return cv2.imdecode(encoded, cv2.IMREAD_COLOR)


def paragraph():
    image = np.full((518, 404, 3), 255, np.uint8)
    cv2.putText(image, 'Unique short report 726', (90, 220), cv2.FONT_HERSHEY_SIMPLEX, .45, (30, 30, 30), 1)
    cv2.putText(image, 'A small paragraph', (90, 240), cv2.FONT_HERSHEY_SIMPLEX, .45, (60, 60, 60), 1)
    return image


def test_gradient_jpeg_waits_without_initializing_or_calling_registration(monkeypatch):
    blank = wallpaper()
    assert to_gray(blank).std() > 8
    assert not observable_content(to_gray(blank))
    stitcher = Stitcher()
    monkeypatch.setattr('gamepilot.nav.stitcher.register', lambda *a, **k: pytest.fail('blank must not invoke registration'))
    for _ in range(12):
        assert stitcher.feed(blank) is Outcome.WAITING
    assert stitcher._frame_size is None
    assert stitcher._canvas.empty and stitcher.last_reference is None
    assert stitcher.placed == 0 and stitcher.error is None
    assert stitcher.feed(paragraph()) is Outcome.PLACED
    assert stitcher.frame_rect == (0, 0, 404, 518)
    reference = stitcher.last_reference
    assert stitcher.feed(blank) is Outcome.WAITING
    assert stitcher.last_reference is reference and stitcher.placed == 1


def test_sparse_unique_paragraph_is_observable_and_tiny_frames_still_skip():
    assert observable_content(to_gray(paragraph()))
    stitcher = Stitcher()
    assert stitcher.feed(np.zeros((10, 10, 3), np.uint8)) is Outcome.SKIPPED
    assert stitcher.feed(paragraph()) is Outcome.PLACED


def test_tiled_positive_evidence_matches_original_native_test():
    def original(gray):
        smooth = cv2.GaussianBlur(gray, (0, 0), 1)
        gx = cv2.Sobel(smooth, cv2.CV_32F, 1, 0) / 8
        gy = cv2.Sobel(smooth, cv2.CV_32F, 0, 1) / 8
        return np.count_nonzero(cv2.magnitude(gx, gy) >= 8) >= 48
    rng = np.random.default_rng(991)
    for shape in ((256, 256), (1497, 696), (518, 404)):
        for amplitude in (0, 3, 8, 16, 64):
            gray = np.clip(128 + rng.normal(0, amplitude, shape), 0, 255).astype(np.uint8)
            assert observable_content(gray) == original(gray)
        for amplitude in (10, 11, 12, 13, 14, 15, 16):
            yy, xx = np.indices(shape)
            gray = (120 + amplitude * (((xx // 5 + yy // 5) % 2) * 2 - 1)).astype(np.uint8)
            assert observable_content(gray) == original(gray)
        for point in ((10, 10), (shape[1] // 4, shape[0] // 2), (shape[1] - 50, shape[0] - 10)):
            gray = np.full(shape, 255, np.uint8)
            cv2.putText(gray, 'Test 72', point, cv2.FONT_HERSHEY_SIMPLEX, .5, 20, 1)
            assert observable_content(gray) == original(gray)


def test_private_real_smooth_wallpaper_waits_until_structured_content():
    root = os.environ.get('GAMEPILOT_REAL_REGISTRATION_FIXTURES')
    if not root:
        pytest.skip('Set GAMEPILOT_REAL_REGISTRATION_FIXTURES to private diagnostics root')
    path = Path(root) / '3cfb260db1ef47e2879bb4bdf830b621'
    reference = cv2.imread(str(path / 'reference.png'))
    current = cv2.imread(str(path / 'current.png'))
    assert reference is not None and current is not None
    # Actual wall has broad variance; raw Laplacian speckles are misleading.
    assert to_gray(reference).std() > 10
    assert np.count_nonzero(abs(cv2.Laplacian(to_gray(reference), cv2.CV_32F)) > 8) >= 24
    stitcher = Stitcher()
    assert stitcher.feed(reference) is Outcome.WAITING
    assert stitcher.feed(current) is Outcome.WAITING
    assert stitcher._frame_size is None and stitcher._canvas.empty
    assert stitcher.feed(paragraph()) is Outcome.PLACED
    assert stitcher.frame_rect == (0, 0, 404, 518)
