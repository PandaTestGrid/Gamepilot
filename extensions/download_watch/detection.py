"""Find a bright, left-filled horizontal bar on a visible track near the bottom."""

from __future__ import annotations

import cv2
import numpy as np


def detect_percent(gray: np.ndarray) -> float | None:
    height, width = gray.shape
    if height < 64 or width < 64:
        return None
    if width > 640:
        gray = cv2.resize(gray, (640, round(height * 640 / width)), interpolation=cv2.INTER_AREA)
    height, width = gray.shape
    band = gray[int(height * 0.80) : int(height * 0.995)].astype(np.float32)
    if len(band) < 10:
        return None
    # Require a track above its local background as well as a clear fill step.
    background = cv2.morphologyEx(band, cv2.MORPH_OPEN, np.ones((13, 1), np.uint8))
    mask = (band - background >= 10).astype(np.uint8)
    stats = cv2.connectedComponentsWithStats(mask, connectivity=8)[2][1:]
    candidates = []
    for x, y, w, h, area in stats:
        if w < width * 0.23 or w > width * 0.96 or not 2 <= h <= 12 or area < w * h * 0.66:
            continue
        if x < width * 0.02 or x + w > width * 0.98 or not x < width / 2 < x + w:
            continue
        profile = np.median(band[y : y + h, x : x + w], axis=0)
        edge = max(3, w // 30)
        left, right = np.median(profile[:edge]), np.median(profile[-edge:])
        if left - right < 18:
            continue
        bright = profile > (left + right) / 2
        split = np.flatnonzero(~bright[edge:])
        fill = int(split[0]) + edge if split.size else w
        if fill >= w - edge or not bright[:edge].all() or bright[fill:].mean() > 0.12:
            continue
        candidates.append((int(w), round(fill / w * 100, 1)))
    return max(candidates)[1] if candidates else None
