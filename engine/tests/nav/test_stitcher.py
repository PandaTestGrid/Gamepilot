"""拼接核心：画布、配准、增量拼接器。不假设任何固定掩码，框什么拼什么。"""

from __future__ import annotations

import numpy as np
import pytest

from gamepilot.nav.canvas import MAX_SIDE, Canvas, CanvasLimitError
from gamepilot.nav.stitch import MAX_IMAGES, stitch_images
from gamepilot.nav.stitcher import ERROR_TOO_LARGE, ERROR_UNALIGNED, MAX_FAILURES, Stitcher


def world(width: int = 1200, height: int = 900, seed: int = 5) -> np.ndarray:
    rng = np.random.default_rng(seed)
    return rng.integers(1, 256, size=(height, width, 3), dtype=np.uint8)


def view(source: np.ndarray, x: int, y: int, size: int = 240) -> np.ndarray:
    return source[y : y + size, x : x + size].copy()


def test_stitcher_recovers_world_without_any_hole() -> None:
    source = world()
    path = [(0, 0), (60, 0), (120, 0), (120, 60), (120, 120), (60, 120), (0, 120), (0, 60)]
    stitcher = Stitcher()
    for x, y in path:
        stitcher.add(view(source, x, y))

    assert stitcher.error is None
    assert (stitcher.frames, stitcher.placed) == (len(path), len(path))
    image = stitcher.image()
    coverage = stitcher.coverage()
    assert image is not None and coverage is not None
    assert image.shape == (360, 360, 3)
    # 路径围成一圈，中间每一个像素都被看到过：不存在需要「补」的洞
    assert coverage.all()
    assert np.array_equal(image, source[:360, :360])


def test_moving_foreground_preserves_first_source_without_fading() -> None:
    source = world()
    stitcher = Stitcher()
    for step, (x, y) in enumerate([(0, 0), (60, 0), (120, 0), (180, 0)]):
        frame = view(source, x, y)
        frame[100:140, 100:140] = 255  # 随帧移动的亮块（模拟玩家标记），始终在画幅中心
        assert stitcher.add(frame) is True, step
    image = stitcher.image()
    assert image is not None
    # Contract changed: no foreground removal by averaging. Existing source is
    # untouched, including its original marker; later markers cannot ghost it.
    assert np.array_equal(image[100:140, 160:180], source[100:140, 160:180])
    assert np.all(image[100:140, 100:140] == 255)


def test_scrolling_list_with_repeated_rows_keeps_constant_step() -> None:
    """列表每隔 90px 重复一行内容，匀速滚动时靠位移外推不会锁错到相邻的重复行。"""
    rng = np.random.default_rng(3)
    tile = rng.integers(0, 256, size=(90, 600, 3), dtype=np.uint8)
    scene = np.tile(tile, (20, 1, 1))
    scene[:, 200:260] = rng.integers(0, 256, size=(1800, 60, 3), dtype=np.uint8)  # 一列独有内容
    stitcher = Stitcher()
    for top in (0, 100, 200, 300, 400):
        assert stitcher.add(scene[top : top + 600]) is True
    image = stitcher.image()
    assert image is not None and image.shape == (1000, 600, 3)
    assert np.array_equal(image, scene[:1000])

def test_same_frame_is_not_stacked_twice() -> None:
    frame = view(world(), 0, 0)
    stitcher = Stitcher()
    assert stitcher.add(frame) is True
    assert stitcher.add(frame.copy()) is False
    assert (stitcher.frames, stitcher.placed) == (2, 1)


def test_flat_background_is_not_matched_as_a_position() -> None:
    """纯色画面没有任何可对齐的信息，不能「匹配上」并乱放。"""
    stitcher = Stitcher()
    assert stitcher.add(np.full((200, 200, 3), 120, dtype=np.uint8)) is False
    assert stitcher.add(np.full((200, 200, 3), 120, dtype=np.uint8)) is False
    assert stitcher.placed == 0 and stitcher.frame_rect is None
    assert stitcher.image() is None and stitcher.error is None
    assert stitcher.add(view(world(), 0, 0)) is True
    assert stitcher.placed == 1 and stitcher.frame_rect == (0, 0, 240, 240)


def test_unrelated_frames_report_error_after_repeated_failures() -> None:
    stitcher = Stitcher()
    assert stitcher.add(view(world(seed=1), 0, 0)) is True
    other = world(seed=2)
    for _ in range(MAX_FAILURES):
        assert stitcher.add(view(other, 0, 0)) is False
    assert stitcher.error == ERROR_UNALIGNED
    assert stitcher.placed == 1
    assert stitcher.image() is not None


def test_error_clears_once_alignment_recovers() -> None:
    source = world(seed=1)
    stitcher = Stitcher()
    stitcher.add(view(source, 0, 0))
    other = world(seed=2)
    for _ in range(MAX_FAILURES):
        stitcher.add(view(other, 0, 0))
    assert stitcher.error == ERROR_UNALIGNED
    assert stitcher.add(view(source, 60, 0)) is True
    assert stitcher.error is None


def test_frame_size_change_is_ignored() -> None:
    source = world()
    stitcher = Stitcher()
    stitcher.add(view(source, 0, 0, 240))
    assert stitcher.add(view(source, 60, 0, 200)) is False
    assert stitcher.placed == 1


def test_too_small_frames_are_skipped() -> None:
    stitcher = Stitcher()
    assert stitcher.add(np.zeros((8, 8, 3), dtype=np.uint8)) is False
    assert stitcher.frames == 0


def test_canvas_limit_stops_growth() -> None:
    source = world(width=600, height=300)
    stitcher = Stitcher()
    stitcher.add(view(source, 0, 0))
    canvas = Canvas()
    canvas.place(view(source, 0, 0), (0, 0))
    with pytest.raises(CanvasLimitError):
        canvas.place(view(source, 0, 0), (MAX_SIDE, 0))
    assert stitcher.error is None and ERROR_TOO_LARGE


def test_canvas_reports_unseen_pixels_as_unknown() -> None:
    source = world()
    canvas = Canvas()
    canvas.place(view(source, 0, 0), (0, 0))
    canvas.place(view(source, 0, 0), (400, 0))  # 两块之间隔着一段没人看过的区域
    coverage = canvas.coverage()
    assert coverage is not None
    assert coverage.shape == (240, 640)
    assert not coverage[:, 240:400].any()
    assert coverage[:, :240].all() and coverage[:, 400:].all()


def test_stitch_images_recovers_source() -> None:
    source = world(1200, 900)
    result = stitch_images([source[:, 0:900], source[:, 150:1050], source[:, 300:1200]])
    assert result.shape == (900, 1200, 3)
    assert np.array_equal(result, source)


def test_stitch_images_count_and_overlap_errors() -> None:
    with pytest.raises(ValueError, match="至少需要 2 张"):
        stitch_images([world(300, 300)])
    with pytest.raises(ValueError, match=f"最多拼接 {MAX_IMAGES} 张"):
        stitch_images([world(64, 64) for _ in range(MAX_IMAGES + 1)])
    with pytest.raises(ValueError, match="重叠区域不足"):
        stitch_images([world(640, 480, seed=1), world(640, 480, seed=2)])
