"""Native quantized terrain proof; smoothing measures pose, never stored pixels."""
from __future__ import annotations

import cv2
import numpy as np


def verify_quantized_terrain(old: np.ndarray, seen: np.ndarray, new: np.ndarray) -> float | None:
    if old.shape != new.shape or old.size > 2_000_000 or min(old.shape) < 128:
        return None
    rows, cols = np.flatnonzero(seen.any(axis=1)), np.flatnonzero(seen.any(axis=0))
    if not len(rows) or not len(cols):
        return None
    box = np.s_[rows[0]:rows[-1] + 1, cols[0]:cols[-1] + 1]
    a, b, mask = old[box], new[box], seen[box]
    if min(a.shape) < 128 or not .5 <= min(a[mask].std(), b[mask].std()) <= 3:
        return None
    if max(a[mask].std(), b[mask].std()) > 3:
        return None
    # Quantization can dominate NCC at one gray level. Require tight ORIGINAL
    # pixel residuals as well as independently unique two-dimensional poses.
    delta = np.abs(a[mask].astype(np.int16) - b[mask])
    if np.mean(delta <= 2) < .98 or float(delta.mean()) > .65:
        return None
    af = cv2.GaussianBlur(a.astype(np.float32), (0, 0), 1)
    bf = cv2.GaussianBlur(b.astype(np.float32), (0, 0), 1)
    votes = []
    for y in np.linspace(40, a.shape[0] - 40, 3).astype(int):
        for x in np.linspace(40, a.shape[1] - 40, 4).astype(int):
            region = np.s_[y - 24:y + 24, x - 24:x + 24]
            surround = np.s_[y - 32:y + 32, x - 32:x + 32]
            if not mask[surround].all():
                return None
            template = bf[region]
            if template.std() < .25:
                return None
            gx, gy = cv2.Sobel(template, cv2.CV_32F, 1, 0), cv2.Sobel(template, cv2.CV_32F, 0, 1)
            eig = np.linalg.eigvalsh([[np.mean(gx * gx), np.mean(gx * gy)],
                                     [np.mean(gx * gy), np.mean(gy * gy)]])
            if eig[0] < .1 * max(eig[1], 1e-6):
                return None
            response = cv2.matchTemplate(af[surround], template, cv2.TM_CCOEFF_NORMED)
            _, peak, _, (px, py) = cv2.minMaxLoc(response)
            if peak < .72 or (px, py) != (8, 8):
                return None
            response[py - 1:py + 2, px - 1:px + 2] = -1
            if peak - float(response.max()) < .06:
                return None
            native_delta = np.abs(a[region].astype(np.int16) - b[region])
            if np.mean(native_delta <= 2) < .98:
                return None
            votes.append(float(np.mean(native_delta <= 2)))
    return float(np.mean(votes)) if len(votes) == 12 else None
