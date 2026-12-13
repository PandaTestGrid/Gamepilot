"""五子棋棋盘识别：15×15，算法在 boardvision.py（线数参数化），这里只固定线数为 15。

输出 {"board", "grid", "stones"}；阈值常量与流程说明见 boardvision.py 文件头。
"""

from __future__ import annotations

from typing import Any

import numpy as np

from .boardvision import (
    CANCELLED,
    NOT_FOUND,
    BoardNotFoundError,
    Detector,
    Lattice,
    check_cancel,
    recognize_board,
)

SIZE = 15

__all__ = ["CANCELLED", "NOT_FOUND", "SIZE", "BoardNotFoundError", "Detector", "Lattice", "check_cancel", "recognize"]


def recognize(frame: np.ndarray, cancel=None) -> dict[str, Any]:
    """设备帧（BGR）→ 15×15 棋盘、归一化网格与棋子数；没有棋盘时抛 BoardNotFoundError。"""
    result = recognize_board(frame, (SIZE,), cancel)
    del result["size"]
    return result
