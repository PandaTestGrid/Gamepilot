"""Symmetric native-raster shape evidence with a hard filled-support floor."""
from __future__ import annotations

import cv2
import numpy as np


def shape_scores(mask: np.ndarray, current: np.ndarray, area: int) -> np.ndarray:
    """Score integer translations without adding any foreground pixels.

    The same small sampling kernel is applied to both observations. Normalized
    energy avoids penalizing a perfectly matching mask just because its boundary
    was blurred. Actual filled-pixel Dice must independently reach .8; smoothing
    cannot manufacture support for a missing or unrelated silhouette.
    """
    template = mask.astype(np.float32)
    observed = current.astype(np.float32)
    overlap = cv2.matchTemplate(observed, template, cv2.TM_CCORR)
    exact = 2 * np.maximum(overlap, 0) / (float(template.sum()) + area)
    soft_template = cv2.GaussianBlur(template, (3, 3), .6)
    soft_current = cv2.GaussianBlur(observed, (3, 3), .6)
    cross = cv2.matchTemplate(soft_current, soft_template, cv2.TM_CCORR)
    energy = cv2.matchTemplate(soft_current * soft_current, np.ones_like(soft_template), cv2.TM_CCORR)
    energy += float(np.square(soft_template).sum())
    symmetric = 2 * np.maximum(cross, 0) / np.maximum(energy, 1e-6)
    blended = .5 * exact + .5 * symmetric
    return np.clip(np.where(exact >= .8, blended, exact), 0, 1)
