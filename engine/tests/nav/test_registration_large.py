"""真实采集尺寸的配准预算、整数精度与负例（不依赖计时断言）。"""

from __future__ import annotations

import cv2
import numpy as np
import pytest

from gamepilot.nav.canvas import Canvas
from gamepilot.nav.registration import register, to_gray


@pytest.fixture(scope="module")
def scene() -> np.ndarray:
    rng = np.random.default_rng(18)
    return rng.integers(0, 256, (1750, 1520, 3), dtype=np.uint8)


@pytest.mark.parametrize("position", [(0, 0), (11, 7), (39, 65), (101, 93)])
def test_large_frame_recovers_exact_original_pixel_position(scene, position, monkeypatch):
    canvas = Canvas()
    canvas.place(scene[:1611, :1363], (0, 0))
    crop = canvas.crop
    calls = []

    def count_crop(*args):
        calls.append(args)
        return crop(*args)

    monkeypatch.setattr(canvas, "crop", count_crop)
    x, y = position
    alignment = register(canvas, to_gray(scene[y:y + 1611, x:x + 1363]), (0, 0))
    assert alignment is not None
    assert (alignment.x, alignment.y) == position
    assert alignment.overlap == pytest.approx((1363 - x) * (1611 - y) / (1363 * 1611))
    # 候选/金字塔层数增加也不得重新读取全分辨率彩色画布。
    assert len(calls) == 1


def test_large_unrelated_random_scene_is_rejected(scene):
    canvas = Canvas()
    canvas.place(scene[:1611, :1363], (0, 0))
    unrelated = np.random.default_rng(912).integers(0, 256, (1611, 1363), dtype=np.uint8)
    assert register(canvas, unrelated, (0, 0)) is None


def test_shared_low_frequency_wallpaper_and_news_are_not_same_scene():
    height, width = 1611, 1363
    y, x = np.mgrid[:height, :width]
    gradient = (40 + 100 * x / width + 50 * y / height).astype(np.float32)
    rng = np.random.default_rng(37)
    wallpaper = gradient + cv2.GaussianBlur(rng.normal(0, 15, (height, width)).astype(np.float32), (0, 0), 10)
    news = gradient.astype(np.uint8)
    for row in range(90, height - 100, 150):
        cv2.rectangle(news, (80, row), (width - 80, row + 60), 170, -1)
        cv2.putText(news, "News: a completely different scene", (100, row + 40), cv2.FONT_HERSHEY_SIMPLEX, 1, 40, 2)
    wallpaper = np.clip(wallpaper, 0, 255).astype(np.uint8)
    news = np.clip(news, 0, 255).astype(np.uint8)
    # 证明不是容易拒绝的随机负例：低频原始颜色相关超过旧的接受阈值。
    assert np.corrcoef(wallpaper.ravel(), news.ravel())[0, 1] > 0.6
    canvas = Canvas()
    canvas.place(cv2.cvtColor(wallpaper, cv2.COLOR_GRAY2BGR), (0, 0))
    assert register(canvas, news, (0, 0)) is None


def test_large_sparse_coverage_is_not_filled_into_evidence(scene):
    canvas = Canvas()
    frame = scene[:1611, :1363]
    # 真实覆盖不足 25%，即使这些像素完全相同也不接受。
    canvas.place(frame[:180], (0, 0))
    canvas.place(frame[-180:], (0, 1431))
    assert register(canvas, to_gray(frame), (0, 0)) is None


def test_alignment_uses_accumulated_pixels_not_latest_frame(scene):
    canvas = Canvas()
    frame = scene[:1611, :1363]
    canvas.place(frame, (0, 0))
    canvas.place(frame, (0, 0))
    # Single-source contract: a later occluder cannot replace or average history.
    obscured = np.full_like(frame, 127)
    canvas.place(obscured, (0, 0))
    alignment = register(canvas, to_gray(frame), (0, 0))
    assert alignment is not None and (alignment.x, alignment.y) == (0, 0)
