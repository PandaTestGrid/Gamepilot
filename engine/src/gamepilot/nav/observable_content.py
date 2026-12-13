"""Structural native-pixel evidence, independent of smooth wallpaper variance."""
from __future__ import annotations

import cv2
import numpy as np


def observable_content(gray: np.ndarray) -> bool:
    """Require a small amount of stable structure, allowing a sparse paragraph.

    Low-frequency gradients may have large global variance, and compression can
    create Laplacian speckles. Smoothing before measuring a meaningful gradient
    excludes both without demanding that text occupy a large image fraction.
    This only decides when to start/wait; it never establishes a displacement.
    """
    # Positive evidence in an interior tile is a subset of the original test,
    # not a sampled rejection. Eight native pixels of halo isolate Gaussian
    # (sigma=1) and Sobel reflect borders. Unproved images retain the full test.
    height, width = gray.shape
    if gray.dtype == np.uint8 and min(height, width) >= 256:
        for fy, fx in ((.5, .25), (.25, .25), (.75, .25), (.5, .5)):
            left = min(width - 96, max(0, int(width * fx) - 48))
            top = min(height - 96, max(0, int(height * fy) - 48))
            tile = gray[top:top + 96, left:left + 96]
            smooth_tile = cv2.GaussianBlur(tile, (0, 0), 1)
            tx = cv2.Sobel(smooth_tile, cv2.CV_32F, 1, 0)[8:-8, 8:-8] / 8
            ty = cv2.Sobel(smooth_tile, cv2.CV_32F, 0, 1)[8:-8, 8:-8] / 8
            if np.count_nonzero(cv2.magnitude(tx, ty) >= 8) >= 48:
                return True
    smooth = cv2.GaussianBlur(gray, (0, 0), 1)
    gx = cv2.Sobel(smooth, cv2.CV_32F, 1, 0) / 8
    gy = cv2.Sobel(smooth, cv2.CV_32F, 0, 1) / 8
    strong = cv2.magnitude(gx, gy) >= 8
    return np.count_nonzero(strong) >= 48
