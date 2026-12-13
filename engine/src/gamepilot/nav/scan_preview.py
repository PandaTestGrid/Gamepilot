"""Bounded live PNG encoding without allocating a native-sized BGRA canvas."""
import base64

import cv2
import numpy as np


def encode_scan_preview(image: np.ndarray, coverage: np.ndarray, max_side: int) -> tuple[str, int, int]:
    height, width = image.shape[:2]
    scale = min(1., max_side / max(width, height))
    shape = (max(1, round(width * scale)), max(1, round(height * scale)))
    if scale < 1:
        color = cv2.resize(image, shape, interpolation=cv2.INTER_AREA)
        # Resize a boolean mask before conversion; only bounded alpha is allocated.
        alpha = cv2.resize(coverage.view(np.uint8), shape, interpolation=cv2.INTER_NEAREST) * 255
    else:
        color = image
        alpha = coverage.astype(np.uint8) * 255
    rgba = np.dstack((color, alpha))
    ok, encoded = cv2.imencode('.png', rgba)
    if not ok:
        raise RuntimeError('预览图编码失败')
    return 'data:image/png;base64,' + base64.b64encode(encoded).decode('ascii'), shape[0], shape[1]
