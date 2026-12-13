"""Fixed-ROI single-icon chroma-mask rotation matching, without training.

Polygon support seeds a learned chroma distribution, never an invented contour;
brightness is a noise floor, not an equally weighted color-distance coordinate.
Mask centroids align rigidly; semantic center/tip follow that same transform and
need not be physical rotation pivots. +/-3 pixels only refine centroid raster error.
Scale is fixed. Scores are evidence, not probability. No GPL/model dependency.
"""

from __future__ import annotations

import base64
import hashlib
import json
import math
import threading
from collections import OrderedDict
from dataclasses import dataclass

import cv2
import numpy as np

MAX_SIDE = 512
MAX_PIXELS = 262_144
MAX_ICON_SIDE = 256
MAX_CACHE_BYTES = 16 * 1024 * 1024
MAX_CACHE_ENTRIES = 4
TRANSLATION = 3
MIN_SCORE = 0.86
MARGIN = 0.035
_CACHE: OrderedDict[str, tuple[Reference, int]] = OrderedDict()
_LOCK = threading.Lock()


@dataclass(frozen=True)
class Reference:
    width: int
    height: int
    center: np.ndarray
    tip: np.ndarray
    color: np.ndarray
    tolerance: np.ndarray
    mask: np.ndarray
    origin: np.ndarray
    coarse: tuple[np.ndarray, ...]
    area: int
    centroid: np.ndarray


def _point(value, width, height):
    point = np.asarray(value, dtype=float)
    if point.shape != (2,) or not np.isfinite(point).all() or (point < 0).any() or (point > 1).any():
        raise ValueError("invalid normalized reference point")
    return point * (width - 1, height - 1)


def _validate_image(image):
    if not isinstance(image, np.ndarray) or image.dtype != np.uint8 or image.ndim != 3 or image.shape[2] != 3:
        raise ValueError("expected uint8 BGR ROI")
    height, width = image.shape[:2]
    if min(width, height) < 5 or max(width, height) > MAX_SIDE or width * height > MAX_PIXELS:
        raise ValueError("fixed ROI exceeds budget: maximum 512 side / 262144 pixels")


def _segment(image, color, tolerance):
    lab = cv2.cvtColor(image, cv2.COLOR_BGR2LAB).astype(np.float32)
    # Independent chroma axes retain textured highlights/shadows without widening
    # brightness and chroma equally. Low-chroma references remain conservative.
    delta = (lab[:, :, 1:] - color[1:]) / tolerance[1:]
    accepted = (np.square(delta).sum(axis=2) <= 1) & (lab[:, :, 0] >= tolerance[0])
    # Distinguishable chromatic foreground must remain closer to its learned
    # chroma than to neutral gray. This relative gate excludes gray light cones
    # without baking in a gold/cyan hue. Neutral (white) icons skip this gate.
    chroma = color[1:] - 128
    if np.linalg.norm(chroma) > 18:
        projected = ((lab[:, :, 1:] - 128) @ chroma) / float(chroma @ chroma)
        accepted &= projected >= 0.55
    mask = accepted.astype(np.uint8)
    # Fill only isolated interior holes; closing must never grow the outer outline.
    closed = cv2.morphologyEx(mask, cv2.MORPH_CLOSE, np.ones((3, 3), np.uint8))
    enclosed = cv2.filter2D(mask, -1, np.ones((3, 3), np.uint8)) >= 7
    return (mask | (closed & enclosed)).astype(np.uint8)


def _touches_boundary(mask):
    return bool(mask[0].any() or mask[-1].any() or mask[:, 0].any() or mask[:, -1].any())


def _rotate(reference, angle):
    size = reference.mask.shape[0]
    matrix = cv2.getRotationMatrix2D(tuple(reference.centroid - reference.origin), -angle, 1)
    return cv2.warpAffine(reference.mask, matrix, (size, size), flags=cv2.INTER_NEAREST)


def _prepare(sample):
    key = hashlib.sha256(json.dumps(sample, sort_keys=True, allow_nan=False).encode()).hexdigest()
    with _LOCK:
        if key in _CACHE:
            _CACHE.move_to_end(key)
            return _CACHE[key][0]
    encoded = sample.get("image")
    if not isinstance(encoded, str) or not encoded.startswith("data:image/png;base64,") or len(encoded) > 2_000_000:
        raise ValueError("reference must be a bounded PNG data URL")
    try:
        data = base64.b64decode(encoded.split(",", 1)[1], validate=True)
    except ValueError as exc:
        raise ValueError("invalid reference PNG") from exc
    if len(data) < 24 or data[:8] != b"\x89PNG\r\n\x1a\n":
        raise ValueError("invalid reference PNG")
    width, height = int.from_bytes(data[16:20], "big"), int.from_bytes(data[20:24], "big")
    if not (5 <= width <= MAX_SIDE and 5 <= height <= MAX_SIDE and width * height <= MAX_PIXELS):
        raise ValueError("reference ROI exceeds budget")
    image = cv2.imdecode(np.frombuffer(data, np.uint8), cv2.IMREAD_COLOR)
    if image is None or image.shape[:2] != (height, width):
        raise ValueError("invalid reference PNG")
    if sample.get("width") != width or sample.get("height") != height:
        raise ValueError("reference dimensions mismatch")
    center, tip = _point(sample.get("center"), width, height), _point(sample.get("tip"), width, height)
    if np.linalg.norm(tip - center) < 2:
        raise ValueError("reference direction too short")
    polygon = sample.get("polygon")
    if not isinstance(polygon, list) or not 3 <= len(polygon) <= 128:
        raise ValueError("reference polygon required")
    points = np.array([_point(point, width, height) for point in polygon], np.float32)
    if cv2.contourArea(points) < 4:
        raise ValueError("reference polygon too small")
    support = np.zeros((height, width), np.uint8)
    cv2.fillPoly(support, [np.rint(points).astype(np.int32)], 1)
    cx, cy = np.rint(center).astype(int)
    lab = cv2.cvtColor(image, cv2.COLOR_BGR2LAB).astype(np.float32)
    yy, xx = np.indices((height, width))
    interior = ((xx - cx) ** 2 + (yy - cy) ** 2 <= 4) & (support != 0)
    if interior.sum() < 9:
        raise ValueError("reference center must be inside the object")
    colors = lab[interior]
    # Keep the stable color cluster containing the center pixel, rather than
    # assuming every pixel of this small disk belongs to a narrow arrow shaft.
    seed = lab[cy, cx]
    colors = colors[np.linalg.norm(colors[:, 1:] - seed[1:], axis=1) <= 16]
    if len(colors) < 5:
        raise ValueError("reference center has no stable interior color cluster")
    color = np.median(colors, axis=0)
    # Expand from the center's chroma into connected reference support, learning
    # the actual illustrated color distribution instead of one center brightness.
    chroma_delta = np.linalg.norm(lab[:, :, 1:] - color[1:], axis=2)
    preliminary = ((chroma_delta <= 22) & (support != 0) & (lab[:, :, 0] >= max(15, color[0] * 0.35))).astype(np.uint8)
    _, clusters = cv2.connectedComponents(preliminary, 8)
    cluster = int(clusters[cy, cx])
    if cluster == 0:
        raise ValueError("reference center has no connected chroma evidence")
    learned = lab[clusters == cluster]
    color = np.median(learned, axis=0)
    spread = np.percentile(np.abs(learned[:, 1:] - color[1:]), 95, axis=0)
    # Axis scales are bounded: uncertain colorful/background mixtures cannot
    # indefinitely expand the model. L contributes only a shadow noise floor.
    axes = np.clip(1.2 * spread + 3, 10, 18)
    tolerance = np.array([max(15, float(np.percentile(learned[:, 0], 2)) * 0.45), *axes], np.float32)
    segmented = _segment(image, color, tolerance)
    _, labels, _, _ = cv2.connectedComponentsWithStats(segmented, 8)
    label = int(labels[cy, cx])
    if label == 0:
        raise ValueError("reference center is not a foreground interior")
    component = (labels == label).astype(np.uint8)
    # The drawn boundary has one-pixel raster uncertainty. Keep the complete
    # source component (never clip to the polygon), but reject material spill
    # beyond a one-pixel annotation tolerance instead of counting edge pixels.
    annotation_margin = cv2.dilate(support, np.ones((3, 3), np.uint8))
    if (component & (1 - annotation_margin)).sum() > max(2, component.sum() * 0.02):
        raise ValueError("参考箭头选区未覆盖完整色域，或箭头与同色背景相连；请将选区边缘向外留少量余量后重设参考")
    if _touches_boundary(component) or component.sum() > width * height * 0.55:
        raise ValueError("reference foreground touches ROI boundary or includes background")
    if cv2.distanceTransform(component, cv2.DIST_L2, 3)[cy, cx] < 1.8:
        raise ValueError("reference center must lie inside solid foreground")
    ys, xs = np.nonzero(component)
    if len(xs) < 16:
        raise ValueError("reference foreground too small")
    centroid = np.array([xs.mean(), ys.mean()])
    radius = int(np.ceil(np.hypot(xs - centroid[0], ys - centroid[1]).max())) + 3
    size = radius * 2 + 1
    if size > MAX_ICON_SIDE:
        raise ValueError("reference icon exceeds rotation budget (256 side)")
    origin = np.floor(centroid).astype(int) - radius
    mask = np.zeros((size, size), np.uint8)
    mask[ys - origin[1], xs - origin[0]] = 1
    reference = Reference(width, height, center, tip, color, tolerance, mask, origin, (), len(xs), centroid)
    coarse = tuple(_rotate(reference, angle) for angle in range(0, 360, 5))
    reference = Reference(width, height, center, tip, color, tolerance, mask, origin, coarse, len(xs), centroid)
    memory = sum(item.nbytes for item in (*coarse, mask, color, center, tip, origin))
    if memory > MAX_CACHE_BYTES:
        raise ValueError("reference exceeds cache budget")
    with _LOCK:
        _CACHE[key] = (reference, memory)
        _CACHE.move_to_end(key)
        while len(_CACHE) > MAX_CACHE_ENTRIES or sum(item[1] for item in _CACHE.values()) > MAX_CACHE_BYTES:
            _CACHE.popitem(last=False)
    return reference


def _distance(a, b):
    return abs((a - b + 180) % 360 - 180)


def _score(mask, current, area):
    from .arrow_shape_score import shape_scores
    return shape_scores(mask, current, area)


def observe(image_bgr, profile_dict):
    """Compatibility API: pixel geometry only, no ndarray diagnostic fields."""
    result = analyze(image_bgr, profile_dict)
    for key in ("_mask", "reason", "diagnostics"):
        result.pop(key, None)
    return result


def analyze(image_bgr, profile_dict):
    """Observe with private uint8 0/255 _mask and JSON reason/diagnostics.

    RPC must remove _mask before serialization. It represents current-frame color
    evidence, including rejected components, not a claim that detection succeeded.
    """
    _validate_image(image_bgr)
    segmented = np.zeros(image_bgr.shape[:2], np.uint8)
    diagnostics = {}

    def finish(status, reason, candidates=None):
        return {
            "status": status,
            "reason": reason,
            "candidates": candidates or [],
            "_mask": segmented * 255,
            "diagnostics": diagnostics.copy(),
        }

    active = profile_dict.get("activeTargetId")
    targets = [target for target in profile_dict.get("targets", []) if active and target.get("id") == active]
    if len(targets) != 1 or not targets[0].get("samples"):
        return finish("unconfigured", "unconfigured")
    sample = targets[0]["samples"][-1]
    reference = _prepare(sample)
    if image_bgr.shape[:2] != (reference.height, reference.width):
        raise ValueError("fixed ROI dimensions changed; annotate this ROI again")
    segmented = _segment(image_bgr, reference.color, reference.tolerance)
    _, labels, stats, _ = cv2.connectedComponentsWithStats(segmented, 8)
    eligible = [
        label
        for label in range(1, len(stats))
        if 0.55 * reference.area <= stats[label, cv2.CC_STAT_AREA] <= 1.6 * reference.area
    ]
    diagnostics.update(
        referenceArea=reference.area,
        foregroundPixels=int(segmented.sum()),
        componentAreas=[int(value) for value in stats[1:, cv2.CC_STAT_AREA]],
        eligibleComponents=len(eligible),
    )
    if len(eligible) > 1:
        return finish("ambiguous", "multiple_foregrounds")
    if not eligible:
        status = (
            "ambiguous"
            if any(stats[label, cv2.CC_STAT_AREA] > 1.6 * reference.area for label in range(1, len(stats)))
            else "not_found"
        )
        return finish(status, "foreground_merged" if status == "ambiguous" else "no_foreground")
    component = (labels == eligible[0]).astype(np.uint8)
    if _touches_boundary(component):
        return finish("not_found", "foreground_clipped")
    ys, xs = np.nonzero(component)
    displacement = np.array([xs.mean(), ys.mean()]) - reference.centroid
    size = reference.mask.shape[0]
    pad = TRANSLATION
    origin = reference.origin - pad + np.rint(displacement).astype(int)
    current = np.zeros((size + 2 * pad, size + 2 * pad), np.uint8)
    px, py = xs - origin[0], ys - origin[1]
    valid = (px >= 0) & (py >= 0) & (px < current.shape[1]) & (py < current.shape[0])
    if not valid.all():
        return finish("not_found", "shape_mismatch")
    current[py, px] = 1
    area = int(component.sum())
    peaks = []
    for angle, mask in zip(range(0, 360, 5), reference.coarse, strict=True):
        _, score, _, location = cv2.minMaxLoc(_score(mask, current, area))
        peaks.append((float(score), angle, location))
    # Refine every potentially competing angular basin, not just the global winner.
    seeds = [peak for peak in peaks if peak[0] >= max(0.70, max(p[0] for p in peaks) - 0.08)]
    angles = {int((peak[1] + offset) % 360) for peak in seeds for offset in range(-5, 6)}
    refined = []
    for angle in sorted(angles):
        mask = _rotate(reference, angle)
        _, score, _, location = cv2.minMaxLoc(_score(mask, current, area))
        refined.append((float(score), angle, location, mask))
    refined.sort(key=lambda item: item[0], reverse=True)
    diagnostics["bestScore"] = float(refined[0][0]) if refined else float(max(p[0] for p in peaks))
    diagnostics["minimumScore"] = MIN_SCORE
    if not refined or refined[0][0] < MIN_SCORE:
        return finish("not_found", "shape_mismatch")
    basins = []
    for peak in refined:
        if not any(_distance(peak[1], other[1]) <= 12 for other in basins):
            basins.append(peak)
    candidates = []
    for score, angle, (x, y), mask in basins[:16]:
        offset = np.rint(displacement) + np.array([x - pad, y - pad], float)
        center = reference.centroid + offset
        radians = math.radians(angle)
        matrix = np.array([[math.cos(radians), -math.sin(radians)], [math.sin(radians), math.cos(radians)]])
        tip = center + matrix @ (reference.tip - reference.centroid)
        center = center + matrix @ (reference.center - reference.centroid)
        delta = tip - center
        my, mx = np.nonzero(mask)
        candidates.append(
            {
                "sampleId": sample["id"],
                "score": score,
                "center": center.tolist(),
                "tip": tip.tolist(),
                "angle": math.degrees(math.atan2(delta[0], -delta[1])) % 360,
                "bbox": [
                    int(reference.origin[0] + offset[0] + mx.min()),
                    int(reference.origin[1] + offset[1] + my.min()),
                    int(mx.max() - mx.min() + 1),
                    int(my.max() - my.min() + 1),
                ],
            }
        )
    ambiguous = len(candidates) > 1 and candidates[0]["score"] - candidates[1]["score"] <= MARGIN
    bx, by, bw, bh = candidates[0]["bbox"]
    if bx < 0 or by < 0 or bx + bw > reference.width or by + bh > reference.height:
        return finish("not_found", "foreground_clipped")
    diagnostics["scoreMargin"] = candidates[0]["score"] - candidates[1]["score"] if len(candidates) > 1 else None
    result = finish(
        "ambiguous" if ambiguous else "matched", "direction_ambiguous" if ambiguous else "matched", candidates
    )
    if not ambiguous:
        result["selected"] = candidates[0]
    return result
