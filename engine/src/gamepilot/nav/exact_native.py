"""Exact native translation shortcut; proposals never substitute for BGR proof."""
from __future__ import annotations

import cv2
import numpy as np

from .canvas import Canvas
from .canvas_sources import CanvasSources
from .registration import OVERLAP_THRESHOLD


def exact_native_position(canvas: Canvas, sources: CanvasSources, previous: np.ndarray,
                          current: np.ndarray, position: tuple[int, int]) -> tuple[int, int] | None:
    if previous.shape != current.shape or not sources.complete:
        return None
    # Only an established zero-render-phase gauge can assign q=p. Unknown or
    # mixed provenance must continue through the normal independent-source path.
    if not sources.records or any(source.pose is None or
            max(abs(source.position[i] - source.pose[i]) for i in (0, 1)) > 1e-6
            for source in sources.records):
        return None
    height, width = current.shape[:2]
    size = min(40, height // 3, width // 3)
    if size < 8:
        return None
    left, top = (width - size) // 2, (height - size) // 2
    old_gray = cv2.cvtColor(previous, cv2.COLOR_BGR2GRAY)
    new_gray = cv2.cvtColor(current, cv2.COLOR_BGR2GRAY)
    patch = new_gray[top:top + size, left:left + size]
    if np.std(patch) < 3:
        return None
    scores = cv2.matchTemplate(old_gray, patch, cv2.TM_CCOEFF_NORMED)
    _, score, _, peak = cv2.minMaxLoc(scores)
    # Normalized template arithmetic can lose several ulps even for identical
    # native patches. This is only a proposal; full BGR equality below is exact.
    if score < .99:
        return None
    px, py = peak
    scores[max(0, py - 1):py + 2, max(0, px - 1):px + 2] = -1
    if np.max(scores) >= score - .001:
        return None
    dx, dy = px - left, py - top
    x0, y0 = max(0, dx), max(0, dy)
    x1, y1 = min(width, width + dx), min(height, height + dy)
    if (x1 - x0) * (y1 - y0) < width * height * OVERLAP_THRESHOLD.get():
        return None
    if not np.array_equal(previous[y0:y1, x0:x1], current[y0 - dy:y1 - dy, x0 - dx:x1 - dx]):
        return None
    proposed = position[0] + dx, position[1] + dy
    native, seen = canvas.crop_native(*proposed, width, height)
    if np.mean(seen) < OVERLAP_THRESHOLD.get() or not np.array_equal(native[seen], current[seen]):
        return None
    return proposed
