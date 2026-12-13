"""Training-free replay metrics on explicitly supplied annotated frames.

Truth centers and observer coordinates are pixels in the supplied frame. Angles
are screen bearings in degrees. Unknown truth contributes latency, never accuracy.
The report describes this dataset only; it is not a calibrated confidence claim.
"""
from __future__ import annotations

import hashlib
import json
import math
import time
from collections import Counter
from collections.abc import Callable, Iterable
from typing import Any

import numpy as np

MAX_CASES = 1000
MAX_CASE_PIXELS = 1_048_576
MAX_TOTAL_PIXELS = 64 * MAX_CASE_PIXELS
STATUSES = {"matched", "not_found", "ambiguous", "unconfigured"}


def _number(value: object, name: str, minimum: float = 0, maximum: float = 1e9) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not minimum <= value <= maximum:
        raise ValueError(f"{name}: expected finite number in [{minimum}, {maximum}]")
    return float(value)


def _text(value: object, name: str) -> str:
    if not isinstance(value, str) or not value.strip() or len(value) > 200:
        raise ValueError(f"{name}: expected nonempty string up to 200 characters")
    return value


def _center(value: object, width: int, height: int) -> list[float]:
    if not isinstance(value, (list, tuple)) or len(value) != 2:
        raise ValueError("center: expected pixel [x,y]")
    return [_number(value[0], "center.x", 0, width - 1), _number(value[1], "center.y", 0, height - 1)]


def _percentiles(values: list[float]) -> dict[str, float | None]:
    return {"p50": float(np.percentile(values, 50)) if values else None,
            "p95": float(np.percentile(values, 95)) if values else None}


def _summary(rows: list[dict[str, Any]]) -> dict[str, Any]:
    counts = Counter(row["classification"] for row in rows)
    positives = sum(row["expected"]["status"] == "matched" for row in rows)
    negatives = sum(row["expected"]["status"] == "not_found" for row in rows)
    associated = sum(row["associated"] is True for row in rows)
    angles = [row["angleError"] for row in rows if row["angleError"] is not None]
    reversed_count = sum(row["reversed"] is True for row in rows)
    rejected = sum(row["status"] != "matched" and row["status"] != "error" for row in rows)
    correct = counts["true_positive"] + counts["correct_rejection"]
    labelled = positives + negatives
    return {"cases": len(rows), "labelled": labelled, "positiveTruth": positives, "negativeTruth": negatives,
            "matched": sum(row["status"] == "matched" for row in rows), "rejected": rejected,
            "errors": counts["error"], "counts": dict(sorted(counts.items())),
            "accuracy": correct / labelled if labelled else None,
            "falsePositiveRate": (counts["false_positive"] + counts["wrong_identity"]) / labelled if labelled else None,
            "negativeFalsePositiveRate": counts["false_positive"] / negatives if negatives else None,
            "missRate": counts["false_negative"] / positives if positives else None,
            "rejectionRate": rejected / len(rows) if rows else None,
            "associated": associated, "angleEvaluated": len(angles), "reversed": reversed_count,
            "reversalRate": reversed_count / len(angles) if angles else None,
            "centerErrorPixels": _percentiles([r["centerError"] for r in rows if r["centerError"] is not None]),
            "angleErrorDegrees": _percentiles(angles),
            "latencyMilliseconds": _percentiles([r["elapsedMs"] for r in rows])}


def evaluate(
    cases: Iterable[dict[str, Any]], profile: dict[str, Any], *,
    observer: Callable[[np.ndarray, dict[str, Any]], dict[str, Any]] | None = None,
    algorithm: str = "perception_matcher.observe", settings: dict[str, Any] | None = None,
    holdout_groups: Iterable[str] = (), distance_gate: float = 8,
    angle_tolerance: float = 15, reverse_tolerance: float = 20,
    clock: Callable[[], float] = time.perf_counter,
) -> dict[str, Any]:
    """Evaluate without tuning, training, device access, or automatic data discovery.

    Explicit group-level holdouts are informational partitions; a profile using
    holdout images is leakage the caller must disclose. Rejections have null pose
    errors, never artificial zeros. A distant selected object is wrong_identity;
    orientation is evaluated only after spatial association.
    """
    if not isinstance(profile, dict):
        raise ValueError("profile: expected object")
    try:
        profile_json = json.dumps(profile, sort_keys=True, allow_nan=False)
    except (TypeError, ValueError) as error:
        raise ValueError("profile: expected finite JSON data") from error
    algorithm = _text(algorithm, "algorithm")
    distance_gate = _number(distance_gate, "distance_gate")
    angle_tolerance = _number(angle_tolerance, "angle_tolerance", 0, 180)
    reverse_tolerance = _number(reverse_tolerance, "reverse_tolerance", 0, 90)
    settings = {} if settings is None else settings
    if not isinstance(settings, dict):
        raise ValueError("settings: expected object")
    try:
        json.dumps(settings, allow_nan=False)
    except (TypeError, ValueError) as error:
        raise ValueError("settings: expected finite JSON data") from error
    if isinstance(holdout_groups, (str, bytes)):
        raise ValueError("holdout groups: expected sequence of groups")
    holdouts = {_text(group, "holdout group") for group in holdout_groups}
    prepared = []
    ids: set[str] = set()
    total_pixels = 0
    for case in cases:
        if len(prepared) >= MAX_CASES or not isinstance(case, dict):
            raise ValueError("cases: invalid case or count budget exceeded")
        case_id, group = _text(case.get("id"), "case.id"), _text(case.get("group"), "case.group")
        if case_id in ids:
            raise ValueError("case.id: duplicate")
        ids.add(case_id)
        image = case.get("image")
        if not isinstance(image, np.ndarray) or image.dtype != np.uint8 or image.ndim != 3 or image.shape[2] != 3:
            raise ValueError("image: expected BGR uint8 image")
        height, width = image.shape[:2]
        total_pixels += height * width
        if min(height, width) < 1 or height * width > MAX_CASE_PIXELS or total_pixels > MAX_TOTAL_PIXELS:
            raise ValueError("image: pixel budget exceeded")
        expected = case.get("expected")
        if not isinstance(expected, dict) or expected.get("status") not in {"matched", "not_found", "unknown"}:
            raise ValueError("expected.status: matched, not_found or unknown required")
        truth = {"status": expected["status"]}
        if truth["status"] == "matched":
            truth["center"] = _center(expected.get("center"), width, height)
            if expected.get("angle") is not None:
                truth["angle"] = _number(expected["angle"], "expected.angle", -360, 360) % 360
        prepared.append((case_id, group, image, truth))
    if not prepared:
        raise ValueError("cases: at least one case required")
    groups = {item[1] for item in prepared}
    if holdouts - groups:
        raise ValueError("holdout groups: unknown group")
    if observer is None:
        from .perception_matcher import observe
        observer = observe
    rows = []
    for case_id, group, image, truth in prepared:
        row = {"id": case_id, "group": group, "split": "holdout" if group in holdouts else "reference",
               "expected": truth, "centerError": None, "angleError": None, "reversed": None,
               "associated": None, "selected": None, "candidates": []}
        started = clock()
        try:
            result = observer(image, profile)
            if not isinstance(result, dict) or result.get("status") not in STATUSES:
                raise ValueError("observer: invalid status")
            candidates = result.get("candidates", [])
            if not isinstance(candidates, list) or len(candidates) > 256:
                raise ValueError("observer: invalid candidate count")
            for candidate in candidates:
                if not isinstance(candidate, dict):
                    raise ValueError("observer: invalid candidate")
                candidate_center = _center(candidate.get("center"), image.shape[1], image.shape[0])
                candidate_angle = _number(candidate.get("angle"), "candidate.angle", -360, 360) % 360
                row["candidates"].append({"center": candidate_center, "angle": candidate_angle,
                                          "sampleId": candidate.get("sampleId")})
            row["status"] = result["status"]
            matched = row["status"] == "matched"
            selected = result.get("selected")
            if matched:
                if not isinstance(selected, dict):
                    raise ValueError("observer: matched requires selected")
                center = _center(selected.get("center"), image.shape[1], image.shape[0])
                angle = _number(selected.get("angle"), "selected.angle", -360, 360) % 360
                row["selected"] = {"center": center, "angle": angle, "sampleId": selected.get("sampleId")}
            if truth["status"] == "unknown":
                classification = "unknown"
            elif truth["status"] == "not_found":
                classification = "false_positive" if matched else "correct_rejection"
            elif not matched:
                classification = "false_negative"
            else:
                error = math.dist(center, truth["center"])
                row["associated"] = error <= distance_gate
                # Keep spatial errors of incorrect identities separately from associated pose percentiles.
                row["associationDistance"] = error
                classification = "wrong_identity" if error > distance_gate else "true_positive"
                if row["associated"]:
                    row["centerError"] = error
                    if "angle" in truth:
                        angle_error = abs((angle - truth["angle"] + 180) % 360 - 180)
                        row["angleError"] = angle_error
                        row["reversed"] = angle_error >= 180 - reverse_tolerance
                        if angle_error > angle_tolerance:
                            classification = "wrong_direction"
            row["classification"] = classification
        except Exception as error:  # One bad frame is evidence, not an aborted/optimistic report.
            row.update(status="error", classification="error", error=f"{type(error).__name__}: {error}")
        elapsed = (clock() - started) * 1000
        if not math.isfinite(elapsed) or elapsed < 0:
            raise ValueError("clock: invalid elapsed time")
        row["elapsedMs"] = elapsed
        rows.append(row)
    return {"version": 1, "algorithm": algorithm, "settings": settings,
            "profileEvidence": {"mapId": profile.get("mapId"), "revision": profile.get("revision"),
                                "activeTargetId": profile.get("activeTargetId"),
                                "sha256": hashlib.sha256(profile_json.encode()).hexdigest()},
            "metricScope": "Pose percentiles include spatially associated matches only; inspect coverage and errors.",
            "policy": {"distanceGatePixels": distance_gate, "angleToleranceDegrees": angle_tolerance,
                       "reverseToleranceDegrees": reverse_tolerance, "coordinateSpace": "input-image-pixels",
                       "holdoutGroups": sorted(holdouts), "splitUnit": "group",
                       "classification": {"false_positive": "matched on negative truth",
                                          "false_negative": "rejected positive truth",
                                          "wrong_identity": "matched positive outside distance gate",
                                          "wrong_direction": "associated positive exceeds angle tolerance; not FP/FN",
                                          "unknown": "unscored regardless of observer output"},
                       "leakage": "Caller must ensure holdout images were not used in profile samples."},
            "summary": _summary(rows),
            "groups": {group: _summary([r for r in rows if r["group"] == group]) for group in sorted(groups)},
            "splits": {split: _summary([r for r in rows if r["split"] == split]) for split in ("reference", "holdout")},
            "cases": rows}
