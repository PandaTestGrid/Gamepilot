"""Read-only tracking of a user-selected screen target.

The tracker deliberately does not OCR the target label or infer arrival.  It only
matches the selected visual patch and returns a normalized centre/bounding box;
input steering is exposed as a pure vector helper.
"""
from __future__ import annotations

import math
import threading
from typing import Any

import cv2
import numpy as np

from .target_masks import mask_placements, parse_exclude_regions

_UNSET = object()


def _finite(raw: object, name: str, low: float, high: float) -> float:
    if isinstance(raw, bool) or not isinstance(raw, (int, float)):
        raise ValueError(f"{name} 必须是有限数字")
    try:
        value = float(raw)
    except OverflowError as error:
        raise ValueError(f"{name} 必须是有限数字") from error
    if not math.isfinite(value) or not low <= value <= high:
        raise ValueError(f"{name} 必须在 {low}..{high} 范围内")
    return value


def _roi(raw: object) -> tuple[float, float, float, float]:
    if not isinstance(raw, (list, tuple)) or len(raw) != 4:
        raise ValueError("roi 必须是 [x,y,width,height]")
    x, y, w, h = (_finite(v, "roi", 0, 1) for v in raw)
    if w <= 0 or h <= 0 or x + w > 1 or y + h > 1:
        raise ValueError("roi 必须是画面内非空矩形")
    return x, y, w, h


def _gray(image: object) -> np.ndarray:
    if not isinstance(image, np.ndarray) or image.dtype != np.uint8 or image.size == 0:
        raise ValueError("画面必须是非空 uint8 图像")
    if image.ndim == 2:
        return image
    if image.ndim == 3 and image.shape[2] == 3:
        return cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
    raise ValueError("画面必须是灰度或 BGR 图像")


def target_direction(x: float, deadzone: float = .08) -> tuple[float, float]:
    """Return a camera-relative unit vector: x error steers, y always advances."""
    x = _finite(x, "x", 0, 1)
    deadzone = _finite(deadzone, "deadzone", 0, .5)
    error = x - .5
    if abs(error) <= deadzone:
        return 0.0, -1.0
    horizontal = -1.0 if error < 0 else 1.0
    return horizontal / math.sqrt(2), -1.0 / math.sqrt(2)


class TargetTracker:
    """Fixed-template full-frame matcher initialized from a normalized ROI."""

    def __init__(self, image: np.ndarray, roi: object, *, min_score: float = .75,
                 ambiguity_margin: float = .05, min_texture: float = 3.0,
                 exclude_regions: object = _UNSET) -> None:
        self.roi = _roi(roi)
        self._threshold_lock = threading.Lock()
        self._settings = (_finite(min_score, "min_score", .5, 1),
                          _finite(ambiguity_margin, "ambiguity_margin", 0, 1),
                          parse_exclude_regions([] if exclude_regions is _UNSET else exclude_regions))
        self.min_texture = _finite(min_texture, "min_texture", 0, 255)
        gray = _gray(image)
        height, width = gray.shape
        x, y, w, h = self.roi
        left, top = int(x * width), int(y * height)
        right, bottom = max(left + 1, int((x + w) * width)), max(top + 1, int((y + h) * height))
        self._shape = gray.shape
        self._template = gray[top:bottom, left:right].copy()
        if self._template.shape[0] < 2 or self._template.shape[1] < 2:
            raise ValueError("roi 太小，无法建立目标模板")
        if float(self._template.std()) <= max(self.min_texture, 1e-6):
            raise ValueError("目标区域纹理不足")
        # Always derive bounded variants from the original selection, never a match.
        # Try the original first so equal scores retain the original geometry.
        self._templates = [self._template]
        sizes = {(self._template.shape[1], self._template.shape[0])}
        for scale in (.85, .9, .95, 1.05, 1.1, 1.15):
            size = (round(self._template.shape[1] * scale),
                    round(self._template.shape[0] * scale))
            if min(size) < 2 or size in sizes or size[0] > width or size[1] > height:
                continue
            sizes.add(size)
            template = cv2.resize(self._template, size, interpolation=cv2.INTER_LINEAR)
            if float(template.std()) > max(self.min_texture, 1e-6):
                self._templates.append(template)

    @property
    def min_score(self) -> float:
        return self.thresholds()[0]

    @property
    def ambiguity_margin(self) -> float:
        return self.thresholds()[1]

    def thresholds(self) -> tuple[float, float]:
        with self._threshold_lock:
            return self._settings[:2]

    def configure(self, *, min_score: float | None = None, ambiguity_margin: float | None = None,
                  exclude_regions: object = _UNSET) -> None:
        # Validate every supplied value before committing the immutable settings tuple.
        score = _finite(min_score, "min_score", .5, 1) if min_score is not None else None
        margin = _finite(ambiguity_margin, "ambiguity_margin", 0, 1) if ambiguity_margin is not None else None
        masks = parse_exclude_regions(exclude_regions) if exclude_regions is not _UNSET else None
        with self._threshold_lock:
            old_score, old_margin, old_masks = self._settings
            self._settings = (old_score if score is None else score,
                              old_margin if margin is None else margin,
                              old_masks if masks is None else masks)

    def match(self, image: np.ndarray) -> dict[str, Any]:
        # A match uses exactly one immutable threshold + exclusion configuration.
        with self._threshold_lock:
            min_score, ambiguity_margin, regions = self._settings
        diagnostics: dict[str, Any] = {"candidates": [], "secondScore": None, "scoreGap": None,
                                       "minScore": min_score, "ambiguityMargin": ambiguity_margin,
                                       "excludeRegions": [list(rect) for rect in regions]}
        gray = _gray(image)
        if gray.shape != self._shape:
            return {**diagnostics, "found": False, "reason": "resolution_changed"}
        th, tw = self._template.shape
        if th > gray.shape[0] or tw > gray.shape[1]:
            return {**diagnostics, "found": False, "reason": "template_out_of_bounds"}
        matches = []
        best, best_loc, best_size = -math.inf, (0, 0), (tw, th)
        any_available = False
        for template in self._templates:
            scores = cv2.matchTemplate(gray, template, cv2.TM_CCOEFF_NORMED)
            scores = np.where(np.isfinite(scores), scores, -np.inf)
            height, width = template.shape
            any_available |= mask_placements(scores, width, height, gray.shape, regions)
            _, score, _, location = cv2.minMaxLoc(scores)
            matches.append((scores, width, height))
            if math.isfinite(score) and score > best:
                best, best_loc, best_size = score, location, (width, height)
        if not math.isfinite(best):
            return {**diagnostics, "found": False, "reason": "low_confidence" if any_available else "masked"}

        def normalized_bbox(location: tuple[int, int], size: tuple[int, int]) -> list[float]:
            return [location[0] / gray.shape[1], location[1] / gray.shape[0],
                    size[0] / gray.shape[1], size[1] / gray.shape[0]]

        diagnostics["candidates"].append({"bbox": normalized_bbox(best_loc, best_size), "score": float(best)})
        # Compare spatially distinct candidates across *all* scales. Substantial
        # overlap with the winner is the same marker, not competing evidence.
        x0, y0 = best_loc
        tw, th = best_size
        second, second_loc, second_size = -math.inf, (0, 0), (tw, th)
        for scores, width, height in matches:
            left, right = max(0, x0-width+1), min(scores.shape[1], x0+tw)
            top, bottom = max(0, y0-height+1), min(scores.shape[0], y0+th)
            xs, ys = np.arange(left, right), np.arange(top, bottom)
            overlap_x = np.minimum(xs + width, x0 + tw) - np.maximum(xs, x0)
            overlap_y = np.minimum(ys + height, y0 + th) - np.maximum(ys, y0)
            same_marker = overlap_y[:, None] * overlap_x[None, :] >= .5 * min(
                tw * th, width * height)
            scores[top:bottom, left:right][same_marker] = -np.inf
            _, score, _, location = cv2.minMaxLoc(scores)
            if math.isfinite(score) and score > second:
                second, second_loc, second_size = score, location, (width, height)
        if math.isfinite(second):
            diagnostics["candidates"].append({"bbox": normalized_bbox(second_loc, second_size), "score": float(second)})
            diagnostics.update(secondScore=float(second), scoreGap=float(best - second))
        diagnostics["score"] = float(best)
        if best < min_score:
            return {**diagnostics, "found": False, "reason": "low_confidence"}
        # Normalized float32 correlation can differ slightly for identical patches
        # at different positions, especially after smoothing/resizing.
        if second >= min_score and float(best) - second <= max(ambiguity_margin, 1e-4):
            return {**diagnostics, "found": False, "reason": "ambiguous"}
        x, y = best_loc
        bbox = (x / gray.shape[1], y / gray.shape[0], tw / gray.shape[1], th / gray.shape[0])
        return {**diagnostics, "found": True, "x": bbox[0] + bbox[2] / 2, "y": bbox[1] + bbox[3] / 2,
                "score": float(best), "bbox": bbox}
