"""围棋棋盘识别：19 / 13 / 9 路自动选择，算法在 boardvision.py（线数参数化）。

输出 {"size", "board", "grid", "stones"}；线数选择、阈值常量与流程说明见 boardvision.py 文件头。
"""

from __future__ import annotations

from typing import Any

import numpy as np

from .boardvision import CANCELLED, NOT_FOUND, BoardNotFoundError, check_cancel, recognize_board

#: 允许的线数；按这个顺序仅在平分时优先靠前（19 路最常见）。
SIZES = (19, 13, 9)

__all__ = ["CANCELLED", "NOT_FOUND", "SIZES", "BoardNotFoundError", "check_cancel", "empty_result", "recognize"]


def recognize(frame: np.ndarray, cancel=None) -> dict[str, Any]:
    """设备帧（BGR）→ 线数 size、size×size 棋盘、归一化网格与棋子数；没有棋盘时抛 BoardNotFoundError。"""
    return recognize_board(frame, SIZES, cancel)


def empty_result() -> dict[str, Any]:
    """没有找到棋盘时的占位结果（与 vision.gomoku 一致：found False、空棋盘、没有网格）。"""
    return {
        "found": False,
        "size": SIZES[0],
        "board": ["." * SIZES[0] for _ in range(SIZES[0])],
        "grid": None,
        "stones": 0,
    }
