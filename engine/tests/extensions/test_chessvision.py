from __future__ import annotations

import numpy as np
import pytest

from gamepilot.core.extensions import chessvision


def row(cx, cy, cls, conf=0.9, size=40.0):
    return [cx, cy, size, size, conf, *[1.0 if i == cls else 0.0 for i in range(15)]]


def test_filter_rows_keeps_confidence_order_and_drops_low_scores():
    rows = [row(100, 100, 3, 0.9), row(300, 300, 10, 0.5), row(50, 50, 14, 0.95)]
    kept = chessvision.filter_rows(rows)
    assert [int(item[5]) for item in kept] == [14, 3]


def test_filter_rows_enforces_piece_limits():
    # 五个红车：只留两个（真实对局里每方最多两个车）。
    kept = chessvision.filter_rows([row(10 + i * 100, 100, 7, 0.9, size=30) for i in range(5)])
    assert len(kept) == 2


def test_filter_rows_suppresses_overlapping_boxes():
    kept = chessvision.filter_rows([row(100, 100, 3, 0.9), row(104, 102, 3, 0.85)])
    assert len(kept) == 1


def test_to_grid_maps_centres_to_columns_and_rows():
    geometry = (10.0, 20.0, 40.0, 45.0)
    detections = [
        [10 + 0, 20 + 0, 10 + 20, 20 + 20, 0.9, 7],  # 左上角 → row 0 col 0
        [10 + 8 * 40 - 10, 20 + 9 * 45 - 10, 10 + 8 * 40 + 10, 20 + 9 * 45 + 10, 0.9, 0],  # 右下角
        [0, 0, 10, 10, 0.9, 14],  # 棋盘框本身不进棋盘
        [10 + 4 * 40 - 10, 20 + 4 * 45 - 10, 10 + 4 * 40 + 10, 20 + 4 * 45 + 10, 0.9, 4],
    ]
    grid = chessvision.to_grid(detections, geometry)
    assert grid[0][0] == "R"
    assert grid[9][8] == "n"
    assert grid[4][4] == "r"
    assert sum(1 for line in grid for cell in line if cell != ".") == 3


def test_camp_and_orientation_follow_the_kings():
    red_bottom = [list(".........") for _ in range(10)]
    red_bottom[9][4] = "K"
    red_bottom[0][4] = "k"
    assert chessvision.camp_of(red_bottom) == "red"
    assert chessvision.orient(red_bottom, "red") == red_bottom

    black_bottom = [list(".........") for _ in range(10)]
    black_bottom[9][4] = "k"
    black_bottom[0][4] = "K"
    assert chessvision.camp_of(black_bottom) == "black"
    flipped = chessvision.orient(black_bottom, "black")
    assert flipped[0][4] == "k" and flipped[9][4] == "K"


def test_recognize_rejects_bad_frames():
    with pytest.raises(ValueError, match="不支持的设备画面"):
        chessvision.recognize(np.zeros((10, 10), dtype=np.uint8), "missing.onnx")


class FakeSession:
    def __init__(self, first, second):
        self.first, self.second, self.calls = first, second, 0

    def run(self, _outputs, _inputs):
        self.calls += 1
        rows = self.first if self.calls == 1 else self.second
        return [np.asarray(rows, dtype=np.float32).reshape(1, -1, 20)]


def test_recognize_runs_two_passes_and_returns_refined_board(monkeypatch):
    frame = np.zeros((400, 500, 3), dtype=np.uint8)
    board = row(250, 200, 14, size=300)
    first = [board]
    # 裁剪后棋盘铺满 640×640；把「红帅」放在下方中间、「黑将」放在上方中间。
    inner_board = row(320, 320, 14, size=640, conf=0.99)
    second = [inner_board]
    for col in range(9):
        second.append(row(40 + col * 70, 590, 10, size=50))  # 红方底排的帅
    second.append(row(320, 590, 10, size=50))
    second.append(row(320, 40, 3, size=50))  # 黑将
    fake = FakeSession(first, second)
    monkeypatch.setattr(chessvision, "session_for", lambda _path: fake)
    result = chessvision.recognize(frame, "model.onnx")
    assert fake.calls == 2
    assert result["camp"] == "red"
    assert result["pieces"] >= 2
    assert len(result["board"]) == 10 and len(result["board"][0]) == 9
    assert set(result["grid"]) == {"x0", "y0", "dx", "dy"}


def test_recognize_reports_missing_board(monkeypatch):
    monkeypatch.setattr(chessvision, "session_for", lambda _path: FakeSession([[row(10, 10, 3)]], []))
    with pytest.raises(ValueError, match="没有找到棋盘"):
        chessvision.recognize(np.zeros((100, 100, 3), dtype=np.uint8), "model.onnx")


def test_fit_lattice_recovers_the_real_intersection_grid():
    # 真实交叉点：x = 20 + col * 35.5，y = 24 + row * 35.7，带 ±1 像素抖动。
    found = [
        (col, row, 20 + col * 35.5 + (1 if (col + row) % 2 else -1), 24 + row * 35.7 + (1 if row % 2 else -1), 0)
        for col in (0, 2, 4, 6, 8)
        for row in (0, 3, 6, 9)
    ]
    x0, y0, dx, dy = chessvision.fit_lattice(found)
    assert abs(x0 - 20) < 1.5 and abs(y0 - 24) < 1.5
    assert abs(dx - 35.5) < 0.5 and abs(dy - 35.7) < 0.5


def test_fit_lattice_needs_two_columns_and_rows():
    assert chessvision.fit_lattice([(1, 1, 50.0, 50.0, 0), (1, 1, 51.0, 51.0, 0)]) is None
    assert chessvision.fit_lattice([]) is None
