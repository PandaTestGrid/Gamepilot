"""Phase displacement with an explicit even DFT origin on both axes."""
from __future__ import annotations

import cv2
import numpy as np


def phase_correlate(old: np.ndarray, new: np.ndarray) -> tuple[tuple[float, float], float]:
    if old.ndim != 2 or old.shape != new.shape:
        raise ValueError('phase inputs must be same-sized gray images')
    height, width = old.shape
    pw, ph = cv2.getOptimalDFTSize(width), cv2.getOptimalDFTSize(height)
    while pw % 2:
        pw = cv2.getOptimalDFTSize(pw + 1)
    while ph % 2:
        ph = cv2.getOptimalDFTSize(ph + 1)
    a, b = np.zeros((ph, pw), np.float32), np.zeros((ph, pw), np.float32)
    a[:height, :width], b[:height, :width] = old, new
    return cv2.phaseCorrelate(a, b)
