"""Bounded first-writer provenance for verification-only rendering compensation.

No canvas pixels are stored, resampled, or changed by this module. Unknown
observations claim ownership too; later known sources cannot replace evidence.
"""
from __future__ import annotations

from dataclasses import dataclass

import cv2
import numpy as np

from .registration import OVERLAP_THRESHOLD, verify_overlap

MAX_SOURCES = 64


@dataclass(frozen=True)
class CanvasSource:
    position: tuple[int, int]
    size: tuple[int, int]
    pose: tuple[float, float] | None


class CanvasSources:
    def __init__(self) -> None:
        self.records: tuple[CanvasSource, ...] = ()
        self.complete = True

    def commit(self, position: tuple[int, int], size: tuple[int, int],
               pose: tuple[float, float] | None) -> None:
        """Call only after the corresponding native canvas placement succeeds."""
        if not self.complete:
            return
        if len(self.records) == MAX_SOURCES:
            # Future pixels have unknown ownership. Conservatively disable the
            # optional verifier rather than evict an earlier first writer.
            self.complete = False
            return
        self.records = (*self.records, CanvasSource(position, size, pose))

    def verify(self, old: np.ndarray, seen: np.ndarray, new: np.ndarray,
               position: tuple[int, int], pose: tuple[float, float]) -> float | None:
        if (not self.complete or len(pose) != 2 or not np.isfinite(pose).all()
                or tuple(round(value) for value in pose) != position):
            return None
        height, width = new.shape
        left, top = position
        claimed = np.zeros_like(seen)
        valid = np.zeros_like(seen)
        corrected = new.copy()
        reference = old.copy()
        current_phase = np.array(position, float) - pose
        kernel = np.ones((5, 5), np.uint8)
        for source in self.records:
            sx, sy = source.position
            sw, sh = source.size
            x0, y0 = max(0, sx - left), max(0, sy - top)
            x1, y1 = min(width, sx + sw - left), min(height, sy + sh - top)
            if x1 <= x0 or y1 <= y0:
                continue
            owner = np.zeros_like(seen)
            owner[y0:y1, x0:x1] = True
            owner &= seen & ~claimed
            claimed |= owner
            if not owner.any():
                continue
            if source.pose is None:
                # Unknown render phase is not permission to hide disagreement.
                if verify_overlap(old, owner, new) is None:
                    return None
                valid |= owner
                continue
            source_phase = np.array(source.position, float) - source.pose
            delta = current_phase - source_phase
            if not np.isfinite(delta).all() or max(abs(delta)) > 1.05:
                return None
            # Match interpolation on both verification copies; moving only new
            # adds asymmetric blur to thin glyphs even with the exact known phase.
            warped = cv2.warpAffine(new, np.float32([[1, 0, -delta[0] / 2], [0, 1, -delta[1] / 2]]),
                                    (width, height), borderMode=cv2.BORDER_REPLICATE)
            old_warped = cv2.warpAffine(old, np.float32([[1, 0, delta[0] / 2], [0, 1, delta[1] / 2]]),
                                        (width, height), borderMode=cv2.BORDER_REPLICATE)
            interior = cv2.erode(owner.astype(np.uint8), kernel, borderType=cv2.BORDER_CONSTANT,
                                 borderValue=0).astype(bool)
            corrected[interior] = warped[interior]
            reference[interior] = old_warped[interior]
            valid |= interior
        if np.any(seen & ~claimed):
            return None
        # Seam trimming must not turn a tiny easy patch into sufficient overlap.
        if np.count_nonzero(valid) < width * height * OVERLAP_THRESHOLD.get():
            return None
        return verify_overlap(reference, valid, corrected, _render_phase=False, _phase_confirmed=True)
