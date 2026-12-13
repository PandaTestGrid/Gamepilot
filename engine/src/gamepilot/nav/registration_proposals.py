"""Bounded translation-only feature proposals; never an acceptance decision."""
from __future__ import annotations

from dataclasses import dataclass

import cv2
import numpy as np


@dataclass(frozen=True)
class SourceFeatures:
    """Owned immutable ORB evidence and the exact image-to-descriptor scale."""
    shape: tuple[int, int]
    scale: float
    points: np.ndarray
    descriptors: np.ndarray | None


def extract_features(
    gray: np.ndarray, seen: np.ndarray | None = None, *, scale: float | None = None,
) -> SourceFeatures:
    if scale is None:
        scale = min(1., 1280 / max(gray.shape))
    small = cv2.resize(gray, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA) if scale < 1 else gray
    mask = None
    if seen is not None:
        mask = cv2.resize(seen.astype(np.uint8), (small.shape[1], small.shape[0]), interpolation=cv2.INTER_NEAREST)
        mask = cv2.erode(mask, np.ones((9, 9), np.uint8))
    keys, descriptors = cv2.ORB_create(nfeatures=2000, fastThreshold=12).detectAndCompute(small, mask)
    points = np.asarray([key.pt for key in keys], dtype=np.float32).reshape(-1, 2)
    points.flags.writeable = False
    if descriptors is not None:
        descriptors.flags.writeable = False
    return SourceFeatures(gray.shape, scale, points, descriptors)


def feature_translations(old: np.ndarray, seen: np.ndarray, new: np.ndarray) -> list[tuple[int, int]]:
    """Find translations beyond the prediction window, without affine warping.

    Descriptors use at most 1280 pixels per side and 2000 corners. Translation
    clusters must independently contain dispersed ratio-tested correspondences.
    Repeated content is not resolved using the motion prediction.
    """
    scale = min(1., 1280 / max(*old.shape, *new.shape))
    return feature_translations_prepared(extract_features(old, seen, scale=scale), extract_features(new, scale=scale))


def feature_translations_prepared(old: SourceFeatures, new: SourceFeatures) -> list[tuple[int, int]]:
    """Same translation voting as the uncached API; no image or acceptance state."""
    if old.scale != new.scale:
        raise ValueError('feature scales must match')
    scale = old.scale
    da, db = old.descriptors, new.descriptors
    if da is None or db is None or min(len(da), len(db)) < 12:
        return []
    matches = [m for pair in cv2.BFMatcher(cv2.NORM_HAMMING).knnMatch(db, da, k=2)
               if len(pair) == 2 for m, n in [pair] if m.distance < .72 * n.distance]
    if len(matches) < 12:
        return []
    src = new.points[[m.queryIdx for m in matches]]
    dst = old.points[[m.trainIdx for m in matches]]
    shifts = (dst - src) / scale
    remaining = np.ones(len(matches), dtype=bool)
    proposals = []
    for _ in range(3):
        if np.count_nonzero(remaining) < 12:
            break
        points = shifts[remaining]
        # A fixed-size displacement histogram is deterministic and translation
        # specific; rotation/zoom cannot silently enter through an affine model.
        bins, counts = np.unique(np.rint(points / 3).astype(int), axis=0, return_counts=True)
        center = bins[np.argmax(counts)] * 3
        inliers = remaining & (np.linalg.norm(shifts - center, axis=1) <= 5)
        center = np.median(shifts[inliers], axis=0)
        inliers = remaining & (np.linalg.norm(shifts - center, axis=1) <= 2)
        remaining[inliers] = False
        if np.count_nonzero(inliers) < 12:
            break
        spread = np.ptp(src[inliers] / scale, axis=0)
        if min(spread) < 32:
            continue
        proposals.append(tuple(round(v) for v in np.median(shifts[inliers], axis=0)))
    return proposals
