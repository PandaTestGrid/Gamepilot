"""处理预设：目前只有「自动」——按直方图拉伸色阶 + Otsu 选阈值。

自动只是**一次性算出参数**给界面填上（之后用户可以继续手调），不作为一种持久状态。
"""

from __future__ import annotations

import cv2
import numpy as np

from .model import Processing
from .processing import apply_levels, ensure_bgr8

#: 计算直方图时用的降采样长边（大图没必要全量算）
_SAMPLE_SIDE = 512
#: 拉伸用的分位点（%）：
_LOW_PERCENTILE = 2.0
_HIGH_PERCENTILE = 98.0


def auto_processing(image: np.ndarray) -> Processing:
    """按当前画面算一组「自动」参数：色阶拉伸 + Otsu 二值化阈值。"""
    gray = cv2.cvtColor(ensure_bgr8(image), cv2.COLOR_BGR2GRAY)
    sample = _downscale(gray)
    black, white = _stretch_points(sample)
    levels = Processing(level_black=black, level_white=white)
    stretched = apply_levels(sample, levels)
    threshold, _ = cv2.threshold(stretched, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)
    return Processing(
        level_black=black,
        level_white=white,
        threshold=max(1, min(255, round(threshold))),
    )


def _downscale(gray: np.ndarray) -> np.ndarray:
    longest = max(gray.shape)
    if longest <= _SAMPLE_SIDE:
        return gray
    scale = _SAMPLE_SIDE / longest
    size = (max(1, round(gray.shape[1] * scale)), max(1, round(gray.shape[0] * scale)))
    return cv2.resize(gray, size, interpolation=cv2.INTER_AREA)


def _stretch_points(gray: np.ndarray) -> tuple[int, int]:
    """分位点当输入黑场/白场；全平坦的图返回默认 0/255。"""
    low = float(np.percentile(gray, _LOW_PERCENTILE))
    high = float(np.percentile(gray, _HIGH_PERCENTILE))
    black = max(0, min(254, round(low)))
    white = max(black + 1, min(255, round(high)))
    if white - black < 8:
        return 0, 255
    return black, white


__all__ = ["auto_processing"]
