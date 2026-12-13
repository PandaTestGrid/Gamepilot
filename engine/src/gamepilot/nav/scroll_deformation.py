"""Conservative, verification-only evidence of transient vertical edge stretch.

This is NOT registration: True permits a caller to wait for another native frame,
never to align, place, resize, or admit this frame. Call only after normal native
registration fails. No images, transforms, or persistent state escape this module.
"""

from __future__ import annotations

import cv2
import numpy as np

_MAX_PIXELS = 2_000_000
_MAX_SIDE = 2048
_MAX_FEATURES = 1800


def is_scroll_deformation(reference: np.ndarray, current: np.ndarray) -> bool:
    """Prove distributed same-content, small vertical-only deformation, or False.

    Inputs are same-sized native uint8 grayscale/BGR images. Unsupported, weak,
    ambiguous, or oversized evidence fails closed. Work is bounded by image size,
    feature count and RANSAC iterations. The private warp only verifies original
    native pixels; it must never become a registration proposal or canvas input.
    """
    if not isinstance(reference, np.ndarray) or not isinstance(current, np.ndarray):
        return False
    if reference.shape != current.shape or reference.dtype != np.uint8 or current.dtype != np.uint8:
        return False
    if reference.ndim not in (2, 3) or (reference.ndim == 3 and reference.shape[2] != 3):
        return False
    h, w = reference.shape[:2]
    if min(h, w) < 96 or max(h, w) > _MAX_SIDE or h * w > _MAX_PIXELS:
        return False
    a = reference if reference.ndim == 2 else cv2.cvtColor(reference, cv2.COLOR_BGR2GRAY)
    b = current if current.ndim == 2 else cv2.cvtColor(current, cv2.COLOR_BGR2GRAY)
    try:
        return _prove(a, b)
    except cv2.error:
        return False


def _prove(a: np.ndarray, b: np.ndarray) -> bool:
    h, w = a.shape
    orb = cv2.ORB_create(nfeatures=_MAX_FEATURES, edgeThreshold=12, fastThreshold=7)
    ka, da = orb.detectAndCompute(a, None)
    kb, db = orb.detectAndCompute(b, None)
    if da is None or db is None or min(len(ka), len(kb)) < 64:
        return False
    matcher = cv2.BFMatcher(cv2.NORM_HAMMING)
    # Ratio *and* reciprocal uniqueness: repeated rows must not vote as evidence.
    reverse = {
        pair[0].queryIdx: pair[0].trainIdx
        for pair in matcher.knnMatch(db, da, k=2)
        if len(pair) == 2 and pair[0].distance < 0.70 * pair[1].distance
    }
    matches = [
        pair[0]
        for pair in matcher.knnMatch(da, db, k=2)
        if len(pair) == 2
        and pair[0].distance < 0.70 * pair[1].distance
        and reverse.get(pair[0].trainIdx) == pair[0].queryIdx
    ]
    if len(matches) < 64:
        return False
    src = np.float32([ka[m.queryIdx].pt for m in matches])
    dst = np.float32([kb[m.trainIdx].pt for m in matches])
    affine, mask = cv2.estimateAffine2D(
        src, dst, ransacReprojThreshold=1.2, maxIters=1200, confidence=0.995, refineIters=10
    )
    if affine is None or mask is None or not np.isfinite(affine).all():
        return False
    if not _bounded_shape(affine, h, w):
        return False
    inliers = mask.ravel().astype(bool)
    if int(inliers.sum()) < 48 or float(inliers.mean()) < 0.65:
        return False
    points = src[inliers]
    if np.ptp(points[:, 0]) < w * 0.25 or np.ptp(points[:, 1]) < h * 0.65:
        return False
    # At least three separated vertical bands must independently observe shape.
    supported = 0
    for band in range(4):
        local = inliers & (src[:, 1] >= band * h / 4) & (src[:, 1] < (band + 1) * h / 4)
        if int(local.sum()) >= 8 and np.ptp(src[local, 0]) >= w * 0.15:
            supported += 1
    if supported < 3:
        return False
    # Refit the constrained axis model on the consensus, removing spurious
    # rotation/shear degrees of freedom rather than accepting a looser warp.
    axis = np.zeros((2, 3), np.float64)
    for dimension in (0, 1):
        design = np.column_stack((src[inliers, dimension], np.ones(int(inliers.sum()))))
        values = dst[inliers, dimension]
        fit = np.linalg.lstsq(design, values, rcond=None)[0]
        for _ in range(2):
            residual = np.abs(design @ fit - values)
            keep = residual <= 0.75
            if int(keep.sum()) < 32:
                return False
            fit = np.linalg.lstsq(design[keep], values[keep], rcond=None)[0]
        axis[dimension, dimension] = fit[0]
        axis[dimension, 2] = fit[1]
    if not _bounded_shape(axis, h, w):
        return False
    # Two independently bounded models, never a free image-driven optimizer.
    # Affine fits retain a tiny renderer shear; the stricter axis fit removes it.
    return _native_agreement(a, b, affine) or _native_agreement(a, b, axis)


def _bounded_shape(affine: np.ndarray, h: int, w: int) -> bool:
    sx, shear_x, dx = affine[0]
    shear_y, sy, dy = affine[1]
    return bool(
        abs(sx - 1) <= 0.004
        and 0.0025 <= abs(sy - 1) <= 0.035
        and abs(sy - sx) >= 0.0025
        and abs(sy - 1) * h >= 2.0
        and max(abs(shear_x), abs(shear_y)) <= 0.002
        and abs(dx) <= max(2.0, w * 0.015)
        and abs(dy) <= h * 0.12
    )


def _native_agreement(a: np.ndarray, b: np.ndarray, affine: np.ndarray) -> bool:
    h, w = a.shape
    warped = cv2.warpAffine(a, affine, (w, h), flags=cv2.INTER_LINEAR)
    valid = cv2.warpAffine(np.ones_like(a), affine, (w, h), flags=cv2.INTER_NEAREST)
    # Erode to exclude interpolation/border artifacts, never compare padding.
    valid = cv2.erode(valid, np.ones((5, 5), np.uint8)).astype(bool)
    if float(valid.mean()) < 0.85:
        return False
    edges = np.zeros_like(valid)
    for image in (warped, b):
        gx = cv2.Sobel(image, cv2.CV_32F, 1, 0)
        gy = cv2.Sobel(image, cv2.CV_32F, 0, 1)
        edges |= np.maximum(np.abs(gx), np.abs(gy)) > 30
    delta = np.abs(warped.astype(np.int16) - b.astype(np.int16))
    # White/background agreement cannot hide mismatched text, headers or rows.
    # Every band, not just the feature-rich/header bands, has to pass.
    for band in range(4):
        lo, hi = band * h // 4, (band + 1) * h // 4
        informative = valid[lo:hi] & edges[lo:hi]
        if int(informative.sum()) < 200:
            return False
        errors = delta[lo:hi][informative]
        if float(errors.mean()) > 18 or float(np.mean(errors <= 32)) < 0.80:
            return False
        if float(np.mean(delta[lo:hi][valid[lo:hi]] > 40)) > 0.035:
            return False
    return True
