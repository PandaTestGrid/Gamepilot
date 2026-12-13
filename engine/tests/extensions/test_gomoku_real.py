"""真机截图回归：手机上的五子棋游戏（浅色木纹棋盘，白子只比木色亮 5~10 级）和手机桌面（没有棋盘）。

截图是 GamePilot 连接的真机用 adb 抓的原始分辨率画面（再存成 JPEG），棋盘由人工逐点核对过。
"""

from pathlib import Path

import cv2
import pytest

from gamepilot.core.extensions import gomokuvision
from gamepilot.core.extensions.boardvision import BoardNotFoundError

DATA = Path(__file__).parent / "data"

EXPECTED = [
    "...............",
    "...............",
    ".........o.....",
    ".......ooxo....",
    "......oxxxo....",
    "....x..oxxx....",
    ".....o.xxox....",
    "......oxox.....",
    "......xoo......",
    ".....oxo.......",
    "......o........",
    ".....x.........",
    "...............",
    "...............",
    "...............",
]


EXPECTED_2 = [
    "...............",
    "...............",
    "........xo.....",
    ".......ooxo....",
    "......oxxxo....",
    "....xo.oxxx....",
    "....xo.xxox....",
    "...o..oxox.....",
    "....o.xoo......",
    ".....oxox......",
    "......o........",
    ".....x.........",
    "...............",
    "...............",
    "...............",
]

# 「挑战成功」结算画面：棋子上有步数数字，连成五子的黑子外有黄圈，最后一手还有十字标记。
EXPECTED_NUMBERED = [
    "...............",
    "...............",
    "...............",
    "...............",
    ".........oo....",
    "......x.oxx....",
    "....ooxooxoo...",
    "....x.oxoxox...",
    "......xx.x.....",
    ".......oxx.....",
    "...............",
    "...............",
    "...............",
    "...............",
    "...............",
]


def load(name: str):
    frame = cv2.imread(str(DATA / name))
    assert frame is not None, name
    return frame


def test_real_phone_board_is_recognised_exactly():
    """32 颗子全部认出：包括紧挨着黑子、臂上没有线、只比木色亮 5~7 级的白子，和带红色十字标记的最后一手。"""
    result = gomokuvision.recognize(load("gomoku_real_phone.jpg"))
    assert result["board"] == EXPECTED
    assert result["stones"] == 32


def test_real_phone_grid_matches_the_board():
    result = gomokuvision.recognize(load("gomoku_real_phone.jpg"))
    frame = load("gomoku_real_phone.jpg")
    height, width = frame.shape[:2]
    grid = result["grid"]
    # 棋盘左边线约在画面宽度的 4%，右边线约 96%；格距约 6.6% 宽 / 2.95% 高。
    assert grid["x0"] * width == pytest.approx(43, abs=3)
    assert (grid["x0"] + 14 * grid["dx"]) * width == pytest.approx(1037, abs=4)
    assert grid["dx"] * width == pytest.approx(grid["dy"] * height, abs=1.5)


def test_phone_home_screen_has_no_board():
    with pytest.raises(BoardNotFoundError):
        gomokuvision.recognize(load("phone_home_screen.jpg"))


def test_second_real_frame_with_low_contrast_white_stones():
    """白子和浅色木纹只差几级亮度，其中三颗紧挨在黑子旁边：38 颗全部认出。"""
    result = gomokuvision.recognize(load("gomoku_real_phone_2.jpg"))
    assert result["board"] == EXPECTED_2
    assert result["stones"] == 38


def test_numbered_stones_on_the_result_screen():
    """棋子上带数字（白子上的灰色数字会压低圆盘亮度）、黄圈和十字标记：27 颗全部认对，黑 14 白 13。"""
    result = gomokuvision.recognize(load("gomoku_real_numbered.jpg"))
    assert result["board"] == EXPECTED_NUMBERED
    assert result["stones"] == 27
