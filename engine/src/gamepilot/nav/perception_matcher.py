"""Taught appearance proposals verified by actual bidirectional image edges.

No training, shape-class prior or legacy fallback. Screen bearings are north=0,
clockwise; evidence scores are not probabilities. Geometry stays in input pixels.
Bounded scales 0.85/1/1.15 and local refinement are not arbitrary-scale recognition.
Budget violations raise ValueError rather than silently skipping samples/angles.
"""

from __future__ import annotations

import base64
import hashlib
import json
import math
import threading
from collections import OrderedDict

import cv2
import numpy as np

from gamepilot.nav.shape_model import ShapePose, build_model, frame_evidence, make_pose, verify_edges

MAX_SAMPLES = 8
MAX_IMAGE_PIXELS = 1_048_576
MAX_IMAGE_SIDE = 2048
MAX_SAMPLE_PIXELS = 1_048_576
MAX_SAMPLE_SIDE = 2048
MAX_TEMPLATE_PIXELS = 65_536
MAX_PNG_BYTES = 8 * 1024 * 1024
MAX_RESPONSE_PIXELS = 80_000_000
MAX_CACHE_BYTES = 32 * 1024 * 1024
MAX_CACHE_ENTRIES = 8
MAX_PREPARED_BYTES = 64 * 1024 * 1024
ANGLE_STEP = 10
PROPOSAL_SCORE = 0.70
ACCEPT_SCORE = 0.90
AMBIGUITY_MARGIN = 0.06
MAX_PEAKS = 8


SCALES = (0.85, 1.0, 1.15)
MAX_REFINEMENTS = 96


_CACHE: OrderedDict[str, tuple[tuple[ShapePose, ...], int]] = OrderedDict()
_CACHE_LOCK = threading.Lock()


def _pose_bytes(pose: ShapePose) -> int:
    return sum(
        array.nbytes for array in (pose.template, pose.mask, pose.edges, pose.gx, pose.gy, pose.center, pose.tip)
    )


def _prepared_bytes(poses: tuple[ShapePose, ...]) -> int:
    size = sum(_pose_bytes(pose) for pose in poses)
    if poses:
        model = poses[0].source
        size += sum(array.nbytes for array in (model.gray, model.mask, model.polygon, model.edges, model.gx, model.gy))
    return size


def _point(value: object, width: int, height: int) -> np.ndarray:
    point = np.asarray(value, dtype=np.float64)
    if point.shape != (2,) or not np.isfinite(point).all() or (point < 0).any() or (point > 1).any():
        raise ValueError("sample coordinates must be finite normalized pairs")
    return point * [width - 1, height - 1]


def _prepare(sample: dict) -> tuple[ShapePose, ...]:
    # Content keys (not revision/id) prevent stale templates after edits or across maps.
    key = hashlib.sha256(json.dumps(sample, sort_keys=True, allow_nan=False).encode()).hexdigest()
    with _CACHE_LOCK:
        cached = _CACHE.get(key)
        if cached is not None:
            _CACHE.move_to_end(key)
            return cached[0]
    image = sample.get("image")
    if (
        not isinstance(image, str)
        or not image.startswith("data:image/png;base64,")
        or len(image) > 4 * ((MAX_PNG_BYTES + 2) // 3) + 22
    ):
        raise ValueError("sample image must be a bounded PNG data URL")
    try:
        data = base64.b64decode(image.split(",", 1)[1], validate=True)
    except ValueError as exc:
        raise ValueError("invalid sample PNG") from exc
    # Read IHDR before imdecode to avoid allocating an unbounded decompressed image.
    if len(data) < 24 or data[:8] != b"\x89PNG\r\n\x1a\n":
        raise ValueError("invalid sample PNG")
    width, height = int.from_bytes(data[16:20], "big"), int.from_bytes(data[20:24], "big")
    if not (1 <= width <= MAX_SAMPLE_SIDE and 1 <= height <= MAX_SAMPLE_SIDE):
        raise ValueError("sample image size exceeds budget")
    if width * height > MAX_SAMPLE_PIXELS or sample.get("width") != width or sample.get("height") != height:
        raise ValueError("sample image dimensions mismatch or exceed budget")
    source = cv2.imdecode(np.frombuffer(data, np.uint8), cv2.IMREAD_COLOR)
    if source is None or source.shape[:2] != (height, width):
        raise ValueError("invalid sample PNG")
    center = _point(sample.get("center"), width, height)
    tip = _point(sample.get("tip"), width, height)
    if np.linalg.norm(tip - center) < 2:
        raise ValueError("sample direction must be at least two pixels long")
    polygon = sample.get("polygon")
    if not isinstance(polygon, list) or not 3 <= len(polygon) <= 128:
        raise ValueError("sample requires a bounded polygon")
    points = np.array([_point(p, width, height) for p in polygon], np.float32)
    if abs(cv2.contourArea(points)) < 4:
        raise ValueError("sample polygon has insufficient area")
    mask = np.zeros((height, width), np.uint8)
    cv2.fillPoly(mask, [np.rint(points).astype(np.int32)], 1)
    gray = cv2.cvtColor(source, cv2.COLOR_BGR2GRAY).astype(np.float32)
    rotations = _rotations(gray, mask, center, tip)
    size = _prepared_bytes(rotations)
    with _CACHE_LOCK:
        if size <= MAX_CACHE_BYTES:
            _CACHE[key] = (rotations, size)
            _CACHE.move_to_end(key)
            while len(_CACHE) > MAX_CACHE_ENTRIES or sum(item[1] for item in _CACHE.values()) > MAX_CACHE_BYTES:
                _CACHE.popitem(last=False)
    return rotations


def _rotations(gray: np.ndarray, mask: np.ndarray, center: np.ndarray, tip: np.ndarray) -> tuple[ShapePose, ...]:
    model = build_model(gray, mask, center, tip, MAX_TEMPLATE_PIXELS)
    if model is None:
        return ()
    poses = []
    size = sum(array.nbytes for array in (model.gray, model.mask, model.polygon, model.edges, model.gx, model.gy))
    for scale in SCALES:
        for angle in range(0, 360, ANGLE_STEP):
            pose = make_pose(model, angle, scale)
            if pose is not None:
                size += _pose_bytes(pose)
                if size > min(MAX_CACHE_BYTES, MAX_PREPARED_BYTES):
                    raise ValueError("rotated templates exceed memory budget; reduce polygon")
                poses.append(pose)
    return tuple(poses)


def _scores(gray: np.ndarray, rotation: ShapePose) -> np.ndarray:
    numerator = cv2.matchTemplate(gray, rotation.template, cv2.TM_CCORR)
    total = cv2.matchTemplate(gray, rotation.mask, cv2.TM_CCORR)
    squared = cv2.matchTemplate(gray * gray, rotation.mask, cv2.TM_CCORR)
    variance = np.maximum(squared - total * total / float(rotation.mask.sum()), 0)
    denominator = np.sqrt(variance * rotation.energy)
    scores = np.full(numerator.shape, -1, np.float32)
    # Exclude constant / near-constant patches (numerical cancellation is not evidence).
    np.divide(numerator, denominator, out=scores, where=variance >= float(rotation.mask.sum()) * 25)
    return np.clip(scores, -1, 1)


def _combined(evidence, pose: ShapePose, ncc: float, x: int, y: int) -> float:
    forward, reverse, orientation = verify_edges(evidence, pose, x, y)
    if min(forward, reverse) < 0.88 or orientation < 0.80:
        return -1.0
    return 0.55 * float(ncc) + 0.15 * (forward + reverse + orientation)


def _refine(
    gray: np.ndarray, evidence, pose: ShapePose, score: float, x: int, y: int
) -> tuple[ShapePose, float, int, int]:
    anchor = np.add(pose.center, (x, y))
    best = (pose, _combined(evidence, pose, score, x, y), x, y)
    for da, ds in ((da, ds) for da in (-5, 0, 5) for ds in (-0.05, 0, 0.05) if da or ds):
        refined = make_pose(pose.source, pose.angle + da, pose.scale + ds)
        if refined is None:
            continue
        rh, rw = refined.mask.shape
        location = anchor - refined.center
        left, top = max(0, round(location[0]) - 2), max(0, round(location[1]) - 2)
        right = min(gray.shape[1], round(location[0]) + rw + 3)
        bottom = min(gray.shape[0], round(location[1]) + rh + 3)
        if right - left < rw or bottom - top < rh:
            continue
        _, value, _, point = cv2.minMaxLoc(_scores(gray[top:bottom, left:right], refined))
        candidate_x, candidate_y = left + point[0], top + point[1]
        combined = _combined(evidence, refined, value, candidate_x, candidate_y)
        if combined > best[1]:
            best = (refined, combined, candidate_x, candidate_y)
    return best


def _angle_distance(a: float, b: float) -> float:
    return abs((a - b + 180) % 360 - 180)


def observe(image_bgr: np.ndarray, profile_dict: dict) -> dict:
    """Return unconfigured/not_found/ambiguous/matched with snapshot-local candidates.

    Only the explicitly active target participates. Multiple similar instances or
    materially different bearings remain ambiguous, including rotational symmetry.
    No image-center prior, polygon shape heuristic or old-facing fallback.
    """
    if (
        not isinstance(image_bgr, np.ndarray)
        or image_bgr.dtype != np.uint8
        or image_bgr.ndim != 3
        or image_bgr.shape[2] != 3
    ):
        raise ValueError("image must be a uint8 BGR image")
    height, width = image_bgr.shape[:2]
    if min(width, height) < 1 or max(width, height) > MAX_IMAGE_SIDE or width * height > MAX_IMAGE_PIXELS:
        raise ValueError("input image exceeds pixel budget")
    active = profile_dict.get("activeTargetId")
    targets = [target for target in profile_dict.get("targets", []) if target.get("id") == active] if active else []
    if len(targets) != 1 or not targets[0].get("samples"):
        return {"status": "unconfigured", "candidates": []}
    samples = targets[0]["samples"]
    if len(samples) > MAX_SAMPLES:
        raise ValueError("active target exceeds sample budget")
    # Preflight before decoding/preparing templates or running correlations.
    if width * height * len(samples) * (360 // ANGLE_STEP) * len(SCALES) > MAX_RESPONSE_PIXELS:
        raise ValueError("matching exceeds response pixel budget; reduce ROI or samples")
    prepared = []
    prepared_bytes = 0
    for sample in samples:
        rotations = _prepare(sample)
        prepared_bytes += _prepared_bytes(rotations)
        if prepared_bytes > MAX_PREPARED_BYTES:
            raise ValueError("rotated templates exceed memory budget; reduce polygon or samples")
        prepared.append((sample, rotations))
    gray = cv2.cvtColor(image_bgr, cv2.COLOR_BGR2GRAY).astype(np.float32)
    evidence = frame_evidence(gray)
    raw = []
    overflow = False
    refinement_count = 0
    for sample, rotations in prepared:
        for rotation in rotations:
            rh, rw = rotation.mask.shape
            if rh > height or rw > width:
                continue
            scores = _scores(gray, rotation)
            for _ in range(MAX_PEAKS):
                _, score, _, location = cv2.minMaxLoc(scores)
                if score < PROPOSAL_SCORE:
                    break
                x, y = location
                radius = max(2, int(rotation.radius * 0.35))
                scores[max(0, y - radius) : y + radius + 1, max(0, x - radius) : x + radius + 1] = -1
                selected_pose = rotation
                rough = verify_edges(evidence, rotation, x, y)
                if min(rough[:2]) < 0.50 or rough[2] < 0.40:
                    continue
                combined_score = _combined(evidence, rotation, score, x, y)
                # Refinement uses the SAME combined evidence and retains the
                # original pose if a higher appearance score has worse edges.
                if score < 0.96 and refinement_count < MAX_REFINEMENTS:
                    refinement_count += 1
                    selected_pose, combined_score, x, y = _refine(gray, evidence, rotation, score, x, y)
                elif score < 0.96:
                    overflow = True
                if combined_score < 0:
                    continue
                center = np.add(selected_pose.center, (x, y))
                tip = np.add(selected_pose.tip, (x, y))
                delta = tip - center
                bx, by, bw, bh = selected_pose.bbox
                raw.append(
                    {
                        "sampleId": sample["id"],
                        "score": combined_score,
                        "center": center.tolist(),
                        "tip": tip.tolist(),
                        "angle": math.degrees(math.atan2(delta[0], -delta[1])) % 360,
                        "bbox": [x + bx, y + by, bw, bh],
                        "_radius": selected_pose.radius,
                    }
                )
            else:
                if cv2.minMaxLoc(scores)[1] >= PROPOSAL_SCORE:
                    overflow = True  # Never call a truncated crowded frame unique.
    raw.sort(key=lambda candidate: candidate["score"], reverse=True)
    candidates = []
    for candidate in raw:
        if any(
            np.linalg.norm(np.array(candidate["center"]) - other["center"])
            <= max(3, min(candidate["_radius"], other["_radius"]) * 0.35)
            and _angle_distance(candidate["angle"], other["angle"]) <= 15
            for other in candidates
        ):
            continue
        candidates.append(candidate)
    for candidate in candidates:
        candidate.pop("_radius")
    if not candidates:
        return {"status": "not_found", "candidates": []}
    if candidates[0]["score"] < ACCEPT_SCORE:
        return {"status": "not_found", "candidates": candidates[:32]}
    ambiguous = overflow or (
        len(candidates) > 1 and candidates[0]["score"] - candidates[1]["score"] <= AMBIGUITY_MARGIN
    )
    result = {"status": "ambiguous" if ambiguous else "matched", "candidates": candidates[:32]}
    if not ambiguous:
        result["selected"] = candidates[0]
    return result
