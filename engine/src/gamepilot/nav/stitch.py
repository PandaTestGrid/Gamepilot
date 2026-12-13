"""多图拼接：按顺序喂给 `Stitcher`，和实时采集用同一套配准与画布。"""

from __future__ import annotations

import numpy as np

from .processing import ensure_bgr8
from .stitcher import MIN_FRAME_SIDE, Outcome, Stitcher

MIN_IMAGES = 2
MAX_IMAGES = 16


def stitch_images(images: list[np.ndarray]) -> np.ndarray:
    """把按顺序拍摄、相邻有重叠的多张截图拼成一张大图（BGR uint8）。"""
    if len(images) < MIN_IMAGES:
        raise ValueError("至少需要 2 张图片才能拼接")
    if len(images) > MAX_IMAGES:
        raise ValueError(f"一次最多拼接 {MAX_IMAGES} 张图片")
    stitcher = Stitcher()
    for index, image in enumerate(images, start=1):
        frame = ensure_bgr8(image)
        if min(frame.shape[:2]) < MIN_FRAME_SIDE:
            raise ValueError(f"第 {index} 张图片太小")
        if stitcher.feed(frame) is Outcome.UNALIGNED:
            raise ValueError(f"第 {index} 张与前面重叠区域不足，请保证相邻截图重叠 30% 以上")
        if stitcher.error is not None:
            raise ValueError(stitcher.error)
    result = stitcher.image()
    if result is None:
        raise ValueError("拼接结果为空")
    return result


__all__ = ["MAX_IMAGES", "MIN_IMAGES", "stitch_images"]
