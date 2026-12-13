from __future__ import annotations

import statistics
import threading
import time

import cv2
import numpy as np
import pytest
from gomoku_synth import PALETTES, Scene, render_scene, render_ui

from gamepilot.core.extensions import chessvision, gomokuvision

EMPTY = ["." * 15] * 15


def assert_matches(scene: Scene, result: dict, tolerance: float = 1.5) -> None:
    height, width = scene.frame.shape[:2]
    grid = result["grid"]
    errors = (
        abs(grid["x0"] * width - scene.x0),
        abs(grid["y0"] * height - scene.y0),
        abs(grid["dx"] * width - scene.dx),
        abs(grid["dy"] * height - scene.dy),
    )
    assert result["board"] == scene.board, "\n".join(
        f"{a}  {b}" for a, b in zip(result["board"], scene.board, strict=True)
    )
    assert result["stones"] == scene.stones
    assert max(errors) < tolerance, errors


def test_board_not_found_is_the_chess_error():
    # 与象棋共用同一个异常类：newvision / 调用方一处捕获即可。
    assert gomokuvision.BoardNotFoundError is chessvision.BoardNotFoundError


@pytest.mark.parametrize("seed", range(24))
def test_random_scenes(seed):
    """随机底色/木纹/格距/偏移/UI/星位/坐标/标记/0~60 颗棋子（散点、连片、连五）。"""
    scene = render_scene(seed)
    assert_matches(scene, gomokuvision.recognize(scene.frame))


@pytest.mark.parametrize("palette", sorted(PALETTES))
@pytest.mark.parametrize("dx", [30.0, 70.0])
def test_every_palette_at_both_spacing_extremes(palette, dx):
    scene = render_scene(100 + int(dx), palette=palette, dx=dx, stones=45, mode="cluster")
    assert_matches(scene, gomokuvision.recognize(scene.frame))


@pytest.mark.parametrize("palette", sorted(PALETTES))
def test_dense_connected_groups(palette):
    scene = render_scene(7, palette=palette, stones=60, mode="cluster", marker=True)
    assert_matches(scene, gomokuvision.recognize(scene.frame))


@pytest.mark.parametrize("seed", [1, 2, 3])
def test_very_dense_position(seed):
    scene = render_scene(seed, stones=90, mode="cluster")
    assert_matches(scene, gomokuvision.recognize(scene.frame))


@pytest.mark.parametrize("seed", range(6))
def test_five_in_a_row_rows(seed):
    scene = render_scene(300 + seed, stones=40, mode="rows")
    assert_matches(scene, gomokuvision.recognize(scene.frame))


@pytest.mark.parametrize("seed", range(6))
def test_last_move_marker_never_changes_the_stone(seed):
    # 红点 / 红圈 / 三角随机出现，棋子很多时标记落在黑子或白子上都要认对。
    scene = render_scene(400 + seed, stones=50, marker=True, mode="scatter")
    assert_matches(scene, gomokuvision.recognize(scene.frame))


@pytest.mark.parametrize(
    "options",
    [
        {"blur": 1.2, "quality": 40},
        {"line_alpha": 0.45},
        {"noise": 5.0, "quality": 60},
        {"stars": False, "labels": False},
        {"width": 720, "height": 1280, "dx": 34.0},
        {"width": 1440, "height": 2560, "dx": 90.0},
    ],
    ids=["blur-jpeg", "faint-lines", "noisy", "plain", "720p", "1440p"],
)
def test_degraded_captures(options):
    scene = render_scene(500, stones=35, **options)
    assert_matches(scene, gomokuvision.recognize(scene.frame))


@pytest.mark.parametrize("palette", sorted(PALETTES))
def test_empty_board_is_found_with_grid_from_lines(palette):
    scene = render_scene(600, palette=palette, stones=0)
    result = gomokuvision.recognize(scene.frame)
    assert result["board"] == EMPTY and result["stones"] == 0
    assert_matches(scene, result)


@pytest.mark.parametrize("seed", range(4))
@pytest.mark.parametrize("wood_panel", [False, True])
def test_ui_without_a_board_raises(seed, wood_panel):
    with pytest.raises(gomokuvision.BoardNotFoundError, match="没有找到棋盘"):
        gomokuvision.recognize(render_ui(seed, wood_panel=wood_panel))


@pytest.mark.parametrize(
    "frame",
    [
        np.zeros((1920, 1080, 3), np.uint8),
        np.full((1920, 1080, 3), 200, np.uint8),
        np.random.default_rng(0).integers(0, 255, (1280, 720, 3), dtype=np.uint8),
    ],
    ids=["black", "grey", "noise"],
)
def test_blank_frames_raise(frame):
    with pytest.raises(gomokuvision.BoardNotFoundError):
        gomokuvision.recognize(frame)


def test_stone_centres_fallback_when_the_lines_cannot_be_seen():
    # 完全没有线条（线条透明度 0）：只能靠黑子斑块拟合格网，再用亮度认白子。
    scene = render_scene(9, line_alpha=0.0, stones=40, labels=False, stars=False, marker=False)
    result = gomokuvision.recognize(scene.frame)
    assert result["board"] == scene.board
    assert_matches(scene, result, tolerance=8)


def test_frame_must_be_bgr_uint8():
    with pytest.raises(ValueError, match="不支持"):
        gomokuvision.recognize(np.zeros((100, 100), np.uint8))
    with pytest.raises(ValueError, match="不支持"):
        gomokuvision.recognize(np.zeros((100, 100, 3), np.float32))
    with pytest.raises(ValueError, match="过大"):
        gomokuvision.recognize(np.zeros((5000, 5000, 3), np.uint8))


def test_cancel_token_stops_recognition():
    scene = render_scene(1, stones=10)
    cancel = threading.Event()
    cancel.set()
    with pytest.raises(RuntimeError, match="已取消"):
        gomokuvision.recognize(scene.frame, cancel)

    # 识别过程中途被取消：在细线图之后的检查点生效。
    cancel = threading.Event()
    original = gomokuvision.Detector.locate

    def locate_then_cancel(self):
        cancel.set()
        return original(self)

    gomokuvision.Detector.locate = locate_then_cancel
    try:
        with pytest.raises(RuntimeError, match="已取消"):
            gomokuvision.recognize(scene.frame, cancel)
    finally:
        gomokuvision.Detector.locate = original


def test_result_is_json_ready_and_normalised():
    scene = render_scene(3, stones=20)
    result = gomokuvision.recognize(scene.frame)
    assert set(result) == {"board", "grid", "stones"}
    assert len(result["board"]) == 15 and all(len(row) == 15 and set(row) <= set(".xo") for row in result["board"])
    assert set(result["grid"]) == {"x0", "y0", "dx", "dy"}
    assert all(type(value) is float and 0 < value < 1 for value in result["grid"].values())
    assert type(result["stones"]) is int
    # 输入帧不会被识别过程改写。
    before = scene.frame.copy()
    gomokuvision.recognize(scene.frame)
    assert np.array_equal(before, scene.frame)


def test_full_hd_frame_takes_under_a_quarter_second():
    scene = render_scene(5, stones=40, width=1080, height=1920)
    assert scene.frame.shape[:2] == (1920, 1080)
    gomokuvision.recognize(scene.frame)
    samples = []
    for _ in range(5):
        start = time.perf_counter()
        gomokuvision.recognize(scene.frame)
        samples.append(time.perf_counter() - start)
    # 目标 150ms；并行跑别的任务时留出余量。
    assert statistics.median(samples) < 0.25, samples


def test_ui_strips_with_periodic_rows_do_not_shift_the_grid():
    # 棋盘正上方一格处有一条贯穿画面的分割线：不能被当成第 0 行而把网格错位一格。
    scene = render_scene(36)
    frame = scene.frame.copy()
    row = round(scene.y0 - scene.dy)
    cv2.line(frame, (0, row), (frame.shape[1] - 1, row), (230, 230, 230), 2)
    assert_matches(scene, gomokuvision.recognize(frame))
