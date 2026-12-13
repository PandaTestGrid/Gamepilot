"""Fixed-north minimap tracking at an explicit, calibrated map/minimap scale.

No scale or heading is inferred. Invalid configuration raises ValueError; a frame
that cannot be located safely returns None. Coordinates use ROI *edge* units,
like normalized ROI coordinates, rather than pixel-center indexing.
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field
from typing import Literal

import cv2
import numpy as np

from .localize import Pose

_MIN_SIDE = 16
_MIN_STD = 2.0 / 255.0
_PEAK_MARGIN = 0.05
_MAX_COARSE_SIDE = 1024
_MAX_CANDIDATES = 16


def _number(raw: object, name: str, low: float, high: float) -> float:
    if isinstance(raw, bool) or not isinstance(raw, (int, float)):
        raise ValueError(f"{name} 必须是有限数值")
    try:
        value = float(raw)
    except OverflowError as exc:
        raise ValueError(f"{name} 必须是有限数值") from exc
    if not math.isfinite(value) or not low <= value <= high:
        raise ValueError(f"{name} 必须在 {low}..{high} 范围内")
    return value


def _vector(raw: object, name: str, size: int) -> tuple[float, ...]:
    if not isinstance(raw, (list, tuple)) or len(raw) != size:
        raise ValueError(f"{name} 必须包含 {size} 个归一化数值")
    return tuple(_number(value, name, 0.0, 1.0) for value in raw)


@dataclass(frozen=True)
class TrackingConfig:
    roi: tuple[float, float, float, float]
    scale: float = 1.0
    anchor: tuple[float, float] = (0.5, 0.5)
    rotating: bool = False
    min_score: float = 0.65

    def __post_init__(self) -> None:
        roi = _vector(self.roi, "roi", 4)
        x, y, width, height = roi
        if width <= 0 or height <= 0 or x + width > 1.0 or y + height > 1.0:
            raise ValueError("roi 必须为画面内非空的归一化 [x,y,w,h]")
        anchor = _vector(self.anchor, "anchor", 2)
        if not isinstance(self.rotating, bool):
            raise ValueError("rotating 必须是 bool")
        if self.rotating:
            raise ValueError("当前小地图定位须固定朝北，不支持 rotating=true")
        object.__setattr__(self, "roi", roi)
        object.__setattr__(self, "anchor", anchor)
        object.__setattr__(self, "scale", _number(self.scale, "scale", 0.1, 8.0))
        object.__setattr__(self, "min_score", _number(self.min_score, "minScore", 0.5, 1.0))

    @classmethod
    def from_dict(cls, raw: object) -> TrackingConfig:
        """Parse only roi, scale, anchor, rotating and minScore (no coercion)."""
        if not isinstance(raw, dict):
            raise ValueError("tracking 配置必须是对象")
        if set(raw) - {"roi", "scale", "anchor", "rotating", "minScore"}:
            raise ValueError("tracking 配置含未知字段")
        if "roi" not in raw:
            raise ValueError("tracking 配置缺少 roi")
        return cls(
            roi=raw["roi"],
            scale=raw.get("scale", 1.0),
            anchor=raw.get("anchor", (0.5, 0.5)),
            rotating=raw.get("rotating", False),
            min_score=raw.get("minScore", 0.65),
        )


def _gray(raw: object) -> np.ndarray | None:
    if not isinstance(raw, np.ndarray) or raw.dtype != np.uint8 or raw.size == 0:
        return None
    if raw.ndim == 2:
        return raw
    if raw.ndim == 3 and raw.shape[2] == 3:
        return cv2.cvtColor(raw, cv2.COLOR_BGR2GRAY)
    return None


def _mask(shape: tuple[int, int], anchor: tuple[float, float]) -> np.ndarray:
    height, width = shape
    y, x = np.ogrid[:height, :width]
    radius = min(height, width)
    outer = (x + 0.5 - width / 2) ** 2 + (y + 0.5 - height / 2) ** 2 <= (0.46 * radius) ** 2
    # The player icon follows the configured anchor, not necessarily the ROI center.
    inner = (x + 0.5 - width * anchor[0]) ** 2 + (y + 0.5 - height * anchor[1]) ** 2
    return (outer & (inner > (0.08 * radius) ** 2)).astype(np.float32)


def _masked_scores(image: np.ndarray, template: np.ndarray, mask: np.ndarray) -> np.ndarray:
    """Masked zero-mean NCC; background under the mask is never scored.

    OpenCV's unmasked CCOEFF cannot exclude HUD. Three FFT-capable correlations
    compute the masked window mean/variance without allocating sliding windows.
    Inputs are float32 grayscale in [0, 1]. Degenerate windows score -1.
    """
    count = float(mask.sum())
    centered = (template - float((template * mask).sum()) / count) * mask
    energy = float((centered * centered).sum())
    shape = (image.shape[0] - template.shape[0] + 1, image.shape[1] - template.shape[1] + 1)
    if energy < count * _MIN_STD**2:
        return np.full(shape, -1.0, dtype=np.float32)
    numerator = cv2.matchTemplate(image, centered, cv2.TM_CCORR)
    total = cv2.matchTemplate(image, mask, cv2.TM_CCORR)
    squares = cv2.matchTemplate(image * image, mask, cv2.TM_CCORR)
    variance = np.maximum(squares - total * total / count, 0)
    valid = variance >= count * _MIN_STD**2
    denominator = np.sqrt(variance * energy)
    scores = np.full_like(numerator, -1)
    np.divide(numerator, denominator, out=scores, where=valid)
    return np.clip(np.nan_to_num(scores, nan=-1.0, posinf=-1.0, neginf=-1.0), -1, 1)


def _peaks(scores: np.ndarray, radius: int, count: int) -> list[tuple[float, int, int]]:
    remaining = scores.copy()
    peaks = []
    for _ in range(count):
        _, score, _, (x, y) = cv2.minMaxLoc(remaining)
        if score <= -1:
            break
        peaks.append((float(score), x, y))
        remaining[max(0, y - radius) : y + radius + 1, max(0, x - radius) : x + radius + 1] = -1
    return peaks


def _match(image: np.ndarray, template: np.ndarray, mask: np.ndarray) -> list[tuple[float, int, int]]:
    height, width = template.shape
    radius = max(2, min(height, width) // 8)
    factor = 1
    # Preserve enough structure in the template; never guess a different scale.
    while max(image.shape) / factor > _MAX_COARSE_SIDE and min(template.shape) / (factor * 2) >= 16:
        factor *= 2
    if factor == 1:
        return _peaks(_masked_scores(image, template, mask), radius, 2)
    small_image = cv2.resize(image, None, fx=1 / factor, fy=1 / factor, interpolation=cv2.INTER_AREA)
    size = (max(1, round(width / factor)), max(1, round(height / factor)))
    small_template = cv2.resize(template, size, interpolation=cv2.INTER_AREA)
    small_mask = (cv2.resize(mask, size, interpolation=cv2.INTER_AREA) >= 0.999).astype(np.float32)
    coarse = _peaks(_masked_scores(small_image, small_template, small_mask), max(2, radius // factor), _MAX_CANDIDATES)
    candidates = []
    for _, x, y in coarse:
        left, top = max(0, x * factor - 2 * factor), max(0, y * factor - 2 * factor)
        right = min(image.shape[1], x * factor + width + 3 * factor)
        bottom = min(image.shape[0], y * factor + height + 3 * factor)
        local = _masked_scores(image[top:bottom, left:right], template, mask)
        candidates.extend((score, px + left, py + top) for score, px, py in _peaks(local, radius, 2))
    candidates.sort(reverse=True)
    # Overlapping refinement windows may describe the same correlation lobe.
    distinct: list[tuple[float, int, int]] = []
    for peak in candidates:
        if all(max(abs(peak[1] - old[1]), abs(peak[2] - old[2])) > radius for old in distinct):
            distinct.append(peak)
    return distinct[:2]


TrackingReason = Literal[
    "invalid_image",
    "roi_too_small",
    "scale_out_of_bounds",
    "insufficient_mask",
    "low_texture",
    "no_match",
    "ambiguous",
]


@dataclass(frozen=True)
class TrackingResult:
    """One matching attempt; rejected coordinates are never exposed."""

    pose: Pose | None
    reason: TrackingReason | None = None
    diagnostics: dict[str, object] = field(default_factory=dict)


def track_diagnostic(map_image: np.ndarray, frame: np.ndarray, config: TrackingConfig) -> TrackingResult:
    """Return a pose or the first concrete rejection reason, without guessing.

    Frame shape is derived from this frame, never from stale external metadata.
    Both grayscale and BGR uint8 images are accepted. ROI edges are rounded and
    must produce at least 16 pixels per side before and after calibrated resize.
    """
    if not isinstance(config, TrackingConfig):
        raise ValueError("config 必须是 TrackingConfig")
    diagnostics: dict[str, object] = {'scale': config.scale, 'minScore': config.min_score,
                                      'requiredMargin': _PEAK_MARGIN}
    world, gray = _gray(map_image), _gray(frame)
    if world is None or gray is None:
        return TrackingResult(None, "invalid_image", diagnostics)
    frame_height, frame_width = gray.shape
    diagnostics.update(frameSize=[frame_width, frame_height], mapSize=[world.shape[1], world.shape[0]])
    x, y, width, height = config.roi
    left, top = round(x * frame_width), round(y * frame_height)
    right, bottom = round((x + width) * frame_width), round((y + height) * frame_height)
    diagnostics['cropSize'] = [right - left, bottom - top]
    if min(right - left, bottom - top) < _MIN_SIDE:
        return TrackingResult(None, "roi_too_small", diagnostics)
    crop = gray[top:bottom, left:right]
    scaled_width, scaled_height = round(crop.shape[1] * config.scale), round(crop.shape[0] * config.scale)
    diagnostics['scaledSize'] = [scaled_width, scaled_height]
    if min(scaled_width, scaled_height) < _MIN_SIDE:
        return TrackingResult(None, "roi_too_small", diagnostics)
    if scaled_width > world.shape[1] or scaled_height > world.shape[0]:
        return TrackingResult(None, "scale_out_of_bounds", diagnostics)
    mask = _mask(crop.shape, config.anchor)
    interpolation = cv2.INTER_AREA if config.scale < 1 else cv2.INTER_LINEAR
    size = (scaled_width, scaled_height)
    template = cv2.resize(crop.astype(np.float32) / 255, size, interpolation=interpolation)
    # Exclude interpolation footprints touching HUD/arrow pixels as well.
    mask = (cv2.resize(mask, size, interpolation=interpolation) >= 0.999).astype(np.float32)
    diagnostics['maskPixels'] = int(mask.sum())
    if mask.sum() < 64:
        return TrackingResult(None, "insufficient_mask", diagnostics)
    texture_std = float(template[mask > 0].std())
    diagnostics['textureStd'] = texture_std
    if texture_std < _MIN_STD:
        return TrackingResult(None, "low_texture", diagnostics)
    peaks = _match(world.astype(np.float32) / 255, template, mask)
    diagnostics.update(bestScore=peaks[0][0] if peaks else None,
                       runnerUpScore=peaks[1][0] if len(peaks) > 1 else None,
                       scoreMargin=peaks[0][0] - peaks[1][0] if len(peaks) > 1 else None)
    if not peaks or peaks[0][0] < config.min_score:
        return TrackingResult(None, "no_match", diagnostics)
    score, match_x, match_y = peaks[0]
    if len(peaks) > 1 and peaks[1][0] >= score - _PEAK_MARGIN:
        return TrackingResult(None, "ambiguous", diagnostics)
    return TrackingResult(
        Pose(match_x + scaled_width * config.anchor[0], match_y + scaled_height * config.anchor[1], score),
        diagnostics=diagnostics,
    )


def track(map_image: np.ndarray, frame: np.ndarray, config: TrackingConfig) -> Pose | None:
    """Compatible pose-only API; matching and rejection thresholds are unchanged."""
    return track_diagnostic(map_image, frame, config).pose


__all__ = ["TrackingConfig", "TrackingReason", "TrackingResult", "track", "track_diagnostic"]
