"""Strict native evidence for dark, low-contrast terrain without strong edges.

This is not a lower edge threshold: every usable patch must independently locate
both axes, agree at the proposed integer position, and have no local alias.
"""
from __future__ import annotations

import cv2
import numpy as np


def verify_low_texture_overlap(old: np.ndarray, seen: np.ndarray, new: np.ndarray) -> float | None:
    """Verify only an existing pose; prediction and blank pixels cannot vote."""
    if min(old.shape) < 96 or old.size > 2_000_000 or old.shape != new.shape:
        return None
    rows, cols = np.flatnonzero(seen.any(axis=1)), np.flatnonzero(seen.any(axis=0))
    if not len(rows) or not len(cols):
        return None
    from .quantized_terrain import verify_quantized_terrain
    quantized = verify_quantized_terrain(old, seen, new)
    if quantized is not None:
        return quantized
    box = np.s_[rows[0]:rows[-1] + 1, cols[0]:cols[-1] + 1]
    a, b, mask = old[box], new[box], seen[box]
    if min(a.shape) < 96 or min(float(a[mask].std()), float(b[mask].std())) < .5:
        return None
    # High-contrast icons/headers use the established verifier, never this path.
    if max(float(a[mask].std()), float(b[mask].std())) > 12:
        return None
    af, bf = a.astype(np.float32), b.astype(np.float32)
    af -= cv2.GaussianBlur(af, (0, 0), 2)
    bf -= cv2.GaussianBlur(bf, (0, 0), 2)
    votes = []
    tested = 0
    radius, half = 8, 24
    for y in np.linspace(half + radius, a.shape[0] - half - radius, 4).astype(int):
        for x in np.linspace(half + radius, a.shape[1] - half - radius, 5).astype(int):
            region = np.s_[y - half:y + half, x - half:x + half]
            surround = np.s_[y - half - radius:y + half + radius, x - half - radius:x + half + radius]
            if not mask[surround].all():
                continue
            template = bf[region]
            if float(template.std()) < .35:
                continue
            gx, gy = cv2.Sobel(template, cv2.CV_32F, 1, 0), cv2.Sobel(template, cv2.CV_32F, 0, 1)
            eig = np.linalg.eigvalsh([[np.mean(gx * gx), np.mean(gx * gy)],
                                     [np.mean(gx * gy), np.mean(gy * gy)]])
            if eig[0] < .05 * max(eig[1], 1e-6):
                continue  # A straight coast/road cannot constrain its tangent.
            tested += 1
            response = cv2.matchTemplate(af[surround], template, cv2.TM_CCOEFF_NORMED)
            _, peak, _, (px, py) = cv2.minMaxLoc(response)
            if peak < .98:
                return None  # Distributed animation cannot be discarded as blank.
            if (px, py) != (radius, radius):
                return None  # Independent measurement contradicts this pose.
            response[py - 1:py + 2, px - 1:px + 2] = -1
            if cv2.minMaxLoc(response)[1] >= peak - .03:
                return None  # Aperture, smooth gradients, or repeated detail.
            delta = np.abs(a[region].astype(np.int16) - b[region])
            close = float(np.mean(delta <= 2))
            if close < .98:
                return None
            votes.append((x, y, close))
    if tested < 8 or len(votes) < 8:
        return None
    points = np.asarray(votes)
    if np.ptp(points[:, 0]) < a.shape[1] * .5 or np.ptp(points[:, 1]) < a.shape[0] * .5:
        return None
    return float(points[:, 2].mean())
