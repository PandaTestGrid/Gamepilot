"""Bounded native-band phase proposals; only full-overlap strict pixels accept.

Temporary validation samples may be resampled; committed source/canvas pixels
never are. Consensus requires independent spatial bands, not a high DFT peak.
"""
from __future__ import annotations

from dataclasses import dataclass
from itertools import combinations

import cv2
import numpy as np

from .phase_measurement import phase_correlate
from .registration import verify_overlap


@dataclass(frozen=True)
class NativePhase:
    dx: int
    dy: int
    shift: tuple[float, float]
    response: float
    score: float


def band_consensus(old: np.ndarray, new: np.ndarray, *, limit: float = 1.05) -> tuple[tuple[float, float], float] | None:
    """At least 3/4 native bands, complete-link .15px in BOTH axes."""
    if old.shape != new.shape or old.ndim != 2 or min(old.shape) < 32:
        return None
    votes = []
    for rows in np.array_split(np.arange(old.shape[0]), 4):
        if len(rows) < 32:
            continue
        a, b = old[rows[0]:rows[-1] + 1], new[rows[0]:rows[-1] + 1]
        shift, response = phase_correlate(a, b)
        if np.isfinite((*shift, response)).all() and response >= .8 and max(map(abs, shift)) <= limit:
            votes.append((shift, response))
    clusters = [items for size in (3, 4) for items in combinations(votes, size)
                if np.max(np.ptp([v[0] for v in items], axis=0)) <= .15]
    if not clusters:
        return None
    medians = [np.median([v[0] for v in items], axis=0) for items in clusters]
    if np.max(np.ptp(medians, axis=0)) > .15:
        return None
    best = max(clusters, key=len)
    phase = tuple(float(v) for v in np.median([v[0] for v in best], axis=0))
    return phase, min(v[1] for v in best)


def verify_band_phase(old_frame: np.ndarray, new_frame: np.ndarray, dx: int, dy: int, *, limit: float = 1.05) -> NativePhase | None:
    """One normalization/re-measurement only; sparse aliases remain caller-owned."""
    if old_frame.shape != new_frame.shape or old_frame.ndim != 2:
        return None
    height, width = old_frame.shape

    def crop(x: int, y: int):
        left, top = max(0, x), max(0, y)
        right, bottom = min(width, width + x), min(height, height + y)
        if min(right - left, bottom - top) < 32 or (right - left) * (bottom - top) < height * width * .25:
            return None
        return old_frame[top:bottom, left:right], new_frame[top - y:bottom - y, left - x:right - x]

    patches = crop(dx, dy)
    if patches is None:
        return None
    result = band_consensus(*patches, limit=limit)
    if result is None:
        return None
    shift, response = result
    ox, oy = round(shift[0]), round(shift[1])
    if ox or oy:
        dx, dy = dx - ox, dy - oy
        patches = crop(dx, dy)
        if patches is None:
            return None
        result = band_consensus(*patches, limit=limit)
        if result is None:
            return None
        shift, response = result
    old, new = patches
    corrected = cv2.warpAffine(new, np.float32([[1, 0, -shift[0]], [0, 1, -shift[1]]]),
                               (new.shape[1], new.shape[0]), borderMode=cv2.BORDER_REPLICATE)
    score = verify_overlap(old[2:-2, 2:-2], np.ones_like(old[2:-2, 2:-2], bool), corrected[2:-2, 2:-2],
                           _render_phase=False, _phase_confirmed=True)
    if score is None:
        return None
    return NativePhase(dx, dy, shift, response, score)
