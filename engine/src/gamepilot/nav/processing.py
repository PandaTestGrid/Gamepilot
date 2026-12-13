"""导航地图图像处理：去噪 → 黑白 → 色阶 → 二值化 → 反相。

- **黑白**：按色相把像素分配到红/黄/绿/青/蓝/洋红六个通道，权重 -100..100 调整该颜色
  在灰度里的明暗（负值压暗、正值提亮），效果类似 Photoshop 的「黑白」调整；
- **色阶**：输入黑场/白场映射到 0..1、可加灰度系数（gamma）、再映射到输出黑场/白场；
- **二值化**：`threshold > 0` 时按阈值二值化；
- 反相最后做。

任一环节需要灰度（黑白权重非零 / 有色阶 / 二值化 / 勾了灰度）时就输出灰度，
**输出统一 3 通道 BGR uint8**，前端可以直接当 `<img>` 显示。
"""

from __future__ import annotations

import cv2
import numpy as np

from .model import MAX_THRESHOLD, MIN_THRESHOLD, Processing

#: 黑白六通道的色相中心（OpenCV 色相 0..179 → 这里换算成 0..360 度）
_BAND_CENTERS = (0.0, 60.0, 120.0, 180.0, 240.0, 300.0)
#: 每个通道的影响半径（度）：超出这个色相距离就不受影响
_BAND_WIDTH = 60.0
#: 权重 ±100 时对灰度的最大加减幅度
_BW_STRENGTH = 60.0


def normalize_processing(raw: object) -> Processing:
    """RPC 入参 → `Processing`（容错 clamp，见 `Processing.from_dict`）。"""
    return Processing.from_dict(raw)


def ensure_bgr8(image: np.ndarray) -> np.ndarray:
    """统一成 3 通道 uint8 BGR（灰度 / BGRA / 非 uint8 都能吃）。"""
    data = np.asarray(image)
    if data.dtype != np.uint8:
        data = np.clip(data, 0, 255).astype(np.uint8)
    if data.ndim == 2:
        return cv2.cvtColor(data, cv2.COLOR_GRAY2BGR)
    if data.ndim == 3 and data.shape[2] == 1:
        return cv2.cvtColor(data[:, :, 0], cv2.COLOR_GRAY2BGR)
    if data.ndim == 3 and data.shape[2] == 4:
        return cv2.cvtColor(data, cv2.COLOR_BGRA2BGR)
    if data.ndim == 3 and data.shape[2] == 3:
        return np.ascontiguousarray(data)
    raise ValueError("图片格式不支持")


def needs_gray(processing: Processing) -> bool:
    """是否必须转灰度：黑白权重、色阶、二值化、或显式勾了灰度。"""
    return processing.grayscale or processing.has_bw or processing.has_levels or processing.threshold > 0


def apply_processing(image: np.ndarray, processing: Processing) -> np.ndarray:
    """按 `processing` 处理图片，返回 3 通道 BGR uint8。"""
    result = ensure_bgr8(image)
    threshold = max(MIN_THRESHOLD, min(MAX_THRESHOLD, int(processing.threshold)))
    if processing.denoise:
        result = cv2.medianBlur(result, 3)
    if processing.has_bw:
        result = apply_black_white(result, processing)
    elif needs_gray(processing):
        result = cv2.cvtColor(result, cv2.COLOR_BGR2GRAY)
    if processing.has_levels and result.ndim == 2:
        result = apply_levels(result, processing)
    if threshold > 0:
        _, result = cv2.threshold(result, threshold, 255, cv2.THRESH_BINARY)
    if result.ndim == 2:
        result = cv2.cvtColor(result, cv2.COLOR_GRAY2BGR)
    if processing.invert:
        result = cv2.bitwise_not(result)
    return np.ascontiguousarray(result)


def apply_black_white(image_bgr: np.ndarray, processing: Processing) -> np.ndarray:
    """按六色通道权重把彩色图转成灰度图（uint8 单通道）。"""
    bgr = ensure_bgr8(image_bgr)
    gray = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY).astype(np.float32)
    weights = processing.bw_weights
    if not any(weights):
        return cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY)
    hsv = cv2.cvtColor(bgr, cv2.COLOR_BGR2HSV)
    hue = hsv[:, :, 0].astype(np.float32) * 2.0
    saturation = hsv[:, :, 1].astype(np.float32) / 255.0
    for center, weight in zip(_BAND_CENTERS, weights, strict=True):
        if weight == 0:
            continue
        distance = np.abs(((hue - center + 180.0) % 360.0) - 180.0)
        membership = np.clip(1.0 - distance / _BAND_WIDTH, 0.0, 1.0)
        gray += membership * saturation * (weight / 100.0 * _BW_STRENGTH)
    return np.clip(gray, 0, 255).astype(np.uint8)


def levels_lut(processing: Processing) -> np.ndarray:
    """色阶查找表：输入黑场/白场 + 灰度系数 → 输出黑场/白场。"""
    black = processing.level_black
    span = max(1, processing.level_white - black)
    values = np.arange(256, dtype=np.float32)
    normalized = np.clip((values - black) / span, 0.0, 1.0)
    normalized = np.power(normalized, 1.0 / processing.level_gamma)
    mapped = processing.level_out_black + normalized * (processing.level_out_white - processing.level_out_black)
    return np.clip(mapped, 0, 255).astype(np.uint8)


def apply_levels(gray: np.ndarray, processing: Processing) -> np.ndarray:
    """对灰度图应用色阶。"""
    return cv2.LUT(gray, levels_lut(processing))


__all__ = [
    "apply_black_white",
    "apply_levels",
    "apply_processing",
    "ensure_bgr8",
    "levels_lut",
    "needs_gray",
    "normalize_processing",
]
