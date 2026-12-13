from __future__ import annotations

import statistics
import threading
import time

import cv2
import numpy as np
import pytest
from gomoku_synth import EXTRA_PALETTES, PALETTES, STAR_POINTS, Scene, render_scene, render_ui

from gamepilot.core.extensions import boardvision, chessvision, govision

SIZES = (19, 13, 9)
#: 各线数的格距范围（像素，1080 宽画面）。
SPACING = {19: (22.0, 45.0), 13: (30.0, 60.0), 9: (40.0, 80.0)}
MODES = ("scatter", "cluster", "blocks", "ko", "edge")


def assert_matches(scene: Scene, result: dict, size: int, tolerance: float = 1.5) -> None:
    height, width = scene.frame.shape[:2]
    grid = result["grid"]
    errors = (
        abs(grid["x0"] * width - scene.x0),
        abs(grid["y0"] * height - scene.y0),
        abs(grid["dx"] * width - scene.dx),
        abs(grid["dy"] * height - scene.dy),
    )
    assert result["size"] == size
    assert result["board"] == scene.board, "\n".join(
        f"{a}  {b}" for a, b in zip(result["board"], scene.board, strict=True)
    )
    assert result["stones"] == scene.stones
    assert max(errors) < tolerance, errors


def scene_for(size: int, seed: int, **options) -> Scene:
    """随机格距（该线数的范围内，非整数）、0~120 子（不超过交叉点的一半）、随机布局。"""
    rng = np.random.default_rng(1000 * size + seed)
    low, high = SPACING[size]
    options.setdefault("dx", float(rng.uniform(low, high)))
    options.setdefault("stones", int(rng.integers(0, min(120, int(0.5 * size * size)) + 1)))
    options.setdefault("mode", str(rng.choice(MODES)))
    if options["mode"] == "edge":
        options["stones"] = min(options["stones"], 2 * size)  # 外两圈几乎全被盖住就和小一圈的棋盘分不开了
    return render_scene(seed, size=size, **options)


def test_board_not_found_is_the_chess_error():
    assert govision.BoardNotFoundError is chessvision.BoardNotFoundError


@pytest.mark.parametrize(("size", "count"), [(19, 24), (13, 16), (9, 16)])
def test_random_scenes(size, count):
    """随机底色/木纹/格距/偏移/UI/星位/坐标/标记/棋子数（散点、连片、大块黑白、打劫、贴边）。"""
    failures = []
    for seed in range(count):
        scene = scene_for(size, seed)
        try:
            assert_matches(scene, govision.recognize(scene.frame), size)
        except (AssertionError, boardvision.BoardNotFoundError) as error:
            failures.append(f"seed {seed}: {str(error)[:300]}")
    assert not failures, "\n".join(failures)


@pytest.mark.parametrize("size", SIZES)
@pytest.mark.parametrize("palette", [*sorted(PALETTES), *sorted(EXTRA_PALETTES)])
@pytest.mark.parametrize("end", [0, 1], ids=["tight", "wide"])
def test_every_palette_at_both_spacing_extremes(size, palette, end):
    dx = SPACING[size][end] + 0.37
    scene = render_scene(
        50 + size + end, size=size, palette=palette, dx=dx, stones=int(0.4 * size * size), mode="cluster"
    )
    assert_matches(scene, govision.recognize(scene.frame), size)


@pytest.mark.parametrize("size", SIZES)
@pytest.mark.parametrize("palette", sorted(PALETTES))
def test_empty_board_is_found_with_the_right_size(size, palette):
    scene = render_scene(600 + size, size=size, palette=palette, stones=0, dx=sum(SPACING[size]) / 2)
    result = govision.recognize(scene.frame)
    assert result["board"] == ["." * size] * size and result["stones"] == 0
    assert_matches(scene, result, size)


@pytest.mark.parametrize("size", SIZES)
@pytest.mark.parametrize("palette", sorted(PALETTES))
def test_star_points_are_not_black_stones(size, palette):
    # 只有星位点，没有棋子：大星位点（半径 ×2）也不能被当成黑子。
    for scale in (1.0, 2.2):
        scene = render_scene(70 + size, size=size, palette=palette, stones=0, dx=SPACING[size][0] + 3, star_scale=scale)
        result = govision.recognize(scene.frame)
        assert result["board"] == scene.board and result["stones"] == 0, scale


@pytest.mark.parametrize("size", SIZES)
@pytest.mark.parametrize("palette", ["light", "dark", "green", "gray"])
def test_stones_on_star_points_black_and_white(size, palette):
    # 星位上放黑/白子（交替），其余星位留空；一并检查棋子压住星位后线/点不会误判。
    cells = {point: ("x" if k % 2 == 0 else "o") for k, point in enumerate(STAR_POINTS[size])}
    cells.update({(point[0] + 1, point[1]): "o" for point in STAR_POINTS[size][:2]})
    scene = render_scene(80 + size, size=size, palette=palette, layout=cells, dx=SPACING[size][0] + 5, marker=False)
    assert_matches(scene, govision.recognize(scene.frame), size)


@pytest.mark.parametrize("size", SIZES)
@pytest.mark.parametrize("seed", range(4))
def test_big_black_and_white_blocks_touching(size, seed):
    # 大块黑白相邻、棋子几乎相切（半径 0.49 格）。
    scene = render_scene(
        300 + seed, size=size, mode="blocks", stones=int(0.4 * size * size), dx=SPACING[size][0] + 8, radius=0.49
    )
    assert_matches(scene, govision.recognize(scene.frame), size)


@pytest.mark.parametrize("size", SIZES)
@pytest.mark.parametrize("seed", range(3))
def test_ko_shape_and_edge_corner_stones(size, seed):
    for mode in ("ko", "edge"):
        scene = render_scene(400 + seed, size=size, mode=mode, stones=min(60, size * 3), dx=SPACING[size][0] + 6)
        assert_matches(scene, govision.recognize(scene.frame), size)


@pytest.mark.parametrize("size", SIZES)
@pytest.mark.parametrize("palette", [*sorted(PALETTES), "pale"])
def test_white_stones_on_light_backgrounds(size, palette):
    # 白子占多数：浅色/灰色底上白子几乎不比底色亮，要靠线被盖住（和阴影）识别。
    cells = {}
    rng = np.random.default_rng(size)
    for k, point in enumerate(rng.permutation(size * size)[: int(0.35 * size * size)]):
        cells[(int(point) % size, int(point) // size)] = "o" if k % 4 else "x"
    scene = render_scene(90 + size, size=size, palette=palette, layout=cells, dx=SPACING[size][0] + 7)
    assert_matches(scene, govision.recognize(scene.frame), size)


@pytest.mark.parametrize("size", SIZES)
@pytest.mark.parametrize("seed", range(4))
def test_last_move_marker_never_changes_the_stone(size, seed):
    scene = scene_for(size, 500 + seed, marker=True, mode="scatter", stones=int(0.3 * size * size))
    assert_matches(scene, govision.recognize(scene.frame), size)


@pytest.mark.parametrize(
    "options",
    [
        {"blur": 1.2, "quality": 40},
        {"line_alpha": 0.45},
        {"noise": 5.0, "quality": 60},
        {"stars": False, "labels": False},
        {"labels": True},
        {"width": 720, "height": 1280},
        {"width": 1440, "height": 2560},
    ],
    ids=["blur-jpeg", "faint-lines", "noisy", "plain", "labels", "720p", "1440p"],
)
@pytest.mark.parametrize("size", SIZES)
def test_degraded_captures(size, options):
    scale = options.get("width", 1080) / 1080
    low, high = SPACING[size]
    scene = render_scene(
        501, size=size, stones=int(0.3 * size * size), dx=(low + high) / 2 * scale, mode="cluster", **options
    )
    assert_matches(scene, govision.recognize(scene.frame), size)


@pytest.mark.parametrize("seed", range(3))
def test_small_spacing_nineteen_lines(seed):
    # 格距 18~20 像素的 19 路（手机上缩得很小的棋盘）。
    scene = render_scene(700 + seed, size=19, stones=70, mode="cluster", dx=18.0 + seed)
    assert_matches(scene, govision.recognize(scene.frame), 19)


@pytest.mark.parametrize("size", SIZES)
def test_the_size_comes_from_the_board_not_from_the_spacing(size):
    # 同一个格距下，三种线数各认各的（13 路棋盘里有 9 路/19 路梳子的子集，不能被带偏）。
    dx = 40.0
    scene = render_scene(800 + size, size=size, stones=int(0.3 * size * size), dx=dx, mode="scatter")
    assert govision.recognize(scene.frame)["size"] == size


@pytest.mark.parametrize("seed", range(4))
@pytest.mark.parametrize("wood_panel", [False, True])
def test_ui_without_a_board_raises(seed, wood_panel):
    with pytest.raises(govision.BoardNotFoundError, match="没有找到棋盘"):
        govision.recognize(render_ui(seed, wood_panel=wood_panel))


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
    with pytest.raises(govision.BoardNotFoundError):
        govision.recognize(frame)


def test_empty_result_matches_the_gomoku_shape():
    result = govision.empty_result()
    assert result == {"found": False, "size": 19, "board": ["." * 19] * 19, "grid": None, "stones": 0}


def test_frame_must_be_bgr_uint8():
    with pytest.raises(ValueError, match="不支持"):
        govision.recognize(np.zeros((100, 100), np.uint8))
    with pytest.raises(ValueError, match="不支持"):
        govision.recognize(np.zeros((100, 100, 3), np.float32))
    with pytest.raises(ValueError, match="过大"):
        govision.recognize(np.zeros((5000, 5000, 3), np.uint8))


def test_cancel_token_stops_recognition():
    scene = render_scene(1, size=19, stones=10, dx=30.0)
    cancel = threading.Event()
    cancel.set()
    with pytest.raises(RuntimeError, match="已取消"):
        govision.recognize(scene.frame, cancel)

    # 识别过程中途被取消：在细线图之后的检查点生效。
    cancel = threading.Event()
    original = boardvision.Detector.locate

    def locate_then_cancel(self):
        cancel.set()
        return original(self)

    boardvision.Detector.locate = locate_then_cancel
    try:
        with pytest.raises(RuntimeError, match="已取消"):
            govision.recognize(scene.frame, cancel)
    finally:
        boardvision.Detector.locate = original


def test_result_is_json_ready_and_normalised():
    scene = render_scene(3, size=13, stones=20, dx=40.0)
    result = govision.recognize(scene.frame)
    assert set(result) == {"size", "board", "grid", "stones"}
    assert result["size"] == 13 and type(result["size"]) is int
    assert len(result["board"]) == 13 and all(len(row) == 13 and set(row) <= set(".xo") for row in result["board"])
    assert set(result["grid"]) == {"x0", "y0", "dx", "dy"}
    assert all(type(value) is float and 0 < value < 1 for value in result["grid"].values())
    assert type(result["stones"]) is int
    # 输入帧不会被识别过程改写。
    before = scene.frame.copy()
    govision.recognize(scene.frame)
    assert np.array_equal(before, scene.frame)


@pytest.mark.parametrize("size", SIZES)
def test_full_hd_frame_takes_under_a_quarter_second(size):
    scene = render_scene(5, size=size, stones=int(0.3 * size * size), width=1080, height=1920, dx=SPACING[size][0] + 4)
    assert scene.frame.shape[:2] == (1920, 1080)
    govision.recognize(scene.frame)
    samples = []
    for _ in range(5):
        start = time.perf_counter()
        govision.recognize(scene.frame)
        samples.append(time.perf_counter() - start)
    # 目标 150ms 左右；并行跑别的任务时留出余量。
    assert statistics.median(samples) < 0.25, samples


def test_ui_strips_with_periodic_rows_do_not_shift_the_grid():
    # 棋盘正上方一格处有一条贯穿画面的分割线：不能被当成第 0 行而把网格错位一格。
    scene = render_scene(36, size=19, dx=30.0, stones=30)
    frame = scene.frame.copy()
    row = round(scene.y0 - scene.dy)
    cv2.line(frame, (0, row), (frame.shape[1] - 1, row), (230, 230, 230), 2)
    assert_matches(scene, govision.recognize(frame), 19)
