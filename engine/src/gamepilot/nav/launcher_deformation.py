"""Bounded WAIT-only evidence for launcher foreground scale animation.

A positive result is deliberately not an alignment: a stationary wallpaper and
scaling foreground cannot be pasted into one translational canvas.
"""

from __future__ import annotations

import cv2
import numpy as np


def is_launcher_deformation(reference: np.ndarray, current: np.ndarray) -> bool:
    """Recognize small coherent scale/restoration with stationary background.

    Native SIFT correspondences establish a unique near-isotropic scale across
    several foreground objects. Distributed unchanged pixels independently
    establish stationary background. No transform or altered image is returned.
    At most 800 features and 750k native pixels are examined; oversized inputs
    fail closed rather than inventing geometric evidence through resizing.
    """
    if (reference.ndim != 2 or reference.shape != current.shape
            or min(reference.shape) < 128 or reference.size > 750_000
            or reference.dtype != np.uint8 or current.dtype != np.uint8):
        return False
    h, w = reference.shape
    # Establish genuinely stationary background, including detail if available.
    # A global translated/zoomed scene must not be classified as launcher wait.
    stationary: list[tuple[int, int]] = []
    for row, yy in enumerate(np.array_split(np.arange(h), 6)):
        for col, xx in enumerate(np.array_split(np.arange(w), 6)):
            region = np.s_[yy[0]:yy[-1] + 1, xx[0]:xx[-1] + 1]
            a, b = reference[region], current[region]
            if float(np.mean(np.abs(a.astype(np.int16) - b) <= 2)) >= .98:
                stationary.append((row, col))
    if (len(stationary) < 12 or len({r for r, _ in stationary}) < 3
            or len({c for _, c in stationary}) < 3):
        return False
    detector = cv2.SIFT_create(nfeatures=800, contrastThreshold=.025)
    ka, da = detector.detectAndCompute(reference, None)
    kb, db = detector.detectAndCompute(current, None)
    if da is None or db is None or min(len(ka), len(kb)) < 24:
        return False
    pairs = cv2.BFMatcher().knnMatch(da, db, k=2)
    matches = [m for pair in pairs if len(pair) == 2 for m, n in [pair]
               if m.distance < .65 * n.distance]
    if len(matches) < 24:
        return False
    old = np.float32([ka[m.queryIdx].pt for m in matches])
    new = np.float32([kb[m.trainIdx].pt for m in matches])
    moving = np.max(np.abs(new - old), axis=1) > .75
    if np.count_nonzero(moving) < 24:
        return False
    old, new = old[moving], new[moving]
    matrix, mask = cv2.estimateAffinePartial2D(
        old, new, method=cv2.RANSAC, ransacReprojThreshold=.8,
        maxIters=600, confidence=.99, refineIters=5,
    )
    if matrix is None or mask is None:
        return False
    good = mask.ravel().astype(bool)
    if np.count_nonzero(good) < 24 or float(good.mean()) < .8:
        return False
    scale = float(np.hypot(matrix[0, 0], matrix[1, 0]))
    rotation = float(abs(np.arctan2(matrix[1, 0], matrix[0, 0])))
    # Scale can shrink or restore, but translation, large zoom and rotation are
    # not this particular transient and must retain ordinary registration rules.
    if not (.94 <= scale <= 1.065 and abs(scale - 1) >= .008) or rotation > .003:
        return False
    center = np.linalg.solve(np.eye(2) - matrix[:, :2], matrix[:, 2])
    if not (.15 * w <= center[0] <= .85 * w and .15 * h <= center[1] <= .85 * h):
        return False
    points = old[good]
    # Several spatially separated foreground objects, not one pulsing icon.
    if np.ptp(points[:, 0]) < w * .55 or np.ptp(points[:, 1]) < h * .35:
        return False
    occupied = {(min(3, int(y * 4 / h)), min(3, int(x * 4 / w))) for x, y in points}
    if len(occupied) < 4 or len({r for r, _ in occupied}) < 2:
        return False
    predicted = old @ matrix[:, :2].T + matrix[:, 2]
    error = np.linalg.norm(predicted - new, axis=1)
    return bool(np.quantile(error[good], .9) <= .7)
