"""Validated template search options and spatial suppression."""

from __future__ import annotations

import math


def matching_options(value):
    if (
        not isinstance(value, dict)
        or not {"confidence", "dedupIou"} <= value.keys()
        or value.keys() - {"confidence", "dedupIou", "scaleMin", "scaleMax", "scaleStep"}
    ):
        raise ValueError("Invalid template matching options")
    if any(isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v) for v in value.values()):
        raise ValueError("Invalid template matching numbers")
    confidence, iou = value["confidence"], value["dedupIou"]
    if not 0.5 <= confidence <= 1 or not 0.1 <= iou <= 0.9:
        raise ValueError("Template matching options outside limits")
    # Obsolete scale fields are accepted only for persisted-client compatibility.
    # They are never consulted: matching is always at recorded source size.
    return confidence, iou


def same_position(a, b):
    if a["regionId"] != b["regionId"]:
        return False
    ax, ay, aw, ah = (a["box"][k] for k in ("x", "y", "width", "height"))
    bx, by, bw, bh = (b["box"][k] for k in ("x", "y", "width", "height"))
    intersection = max(0, min(ax + aw, bx + bw) - max(ax, bx)) * max(0, min(ay + ah, by + bh) - max(ay, by))
    iou = intersection / max(1, aw * ah + bw * bh - intersection)
    contained = intersection / max(1, min(aw * ah, bw * bh)) >= 0.7
    close = abs(ax + aw / 2 - bx - bw / 2) <= 0.5 * min(aw, bw) and abs(ay + ah / 2 - by - bh / 2) <= 0.5 * min(ah, bh)
    # Bottom cards form one horizontal row. A vertically shifted match in
    # the same narrow column is the same card, not another card/pip. Keep
    # this layout rule out of every other region; cross-rank candidates still
    # go through the confidence-gap ambiguity check in suppress().
    bottom_column = (
        a["regionId"] == "bottom"
        and max(aw, bw) <= 1.8 * min(aw, bw)
        and max(0, min(ax + aw, bx + bw) - max(ax, bx)) >= 0.8 * min(aw, bw)
        and abs(ax + aw / 2 - bx - bw / 2) <= 0.25 * min(aw, bw)
        and max(0, min(ay + ah, by + bh) - max(ay, by)) >= 0.2 * min(ah, bh)
        and abs(ay + ah / 2 - by - bh / 2) <= 0.8 * max(ah, bh)
    )
    overlaps = iou >= min(a.get("_dedupIou", 0.3), b.get("_dedupIou", 0.3))
    # Different ranks compete only at an aligned glyph position. Overlapping
    # padded crop rectangles alone must not discard a neighboring exact match.
    if a["label"] != b["label"]:
        return (overlaps and close) or (contained and close) or bottom_column
    return overlaps or (contained and close) or bottom_column


def suppress(candidates):
    candidates = sorted(candidates, key=lambda c: (c.get("_exact", False), c["confidence"]), reverse=True)
    detections = []
    ambiguous = 0
    while candidates:
        best = candidates.pop(0)
        group = [best]
        # Keep the highest-confidence anchor rather than transitive spatial
        # unions, which can chain two genuinely adjacent cards into one group.
        remaining = []
        for other in candidates:
            if same_position(best, other):
                group.append(other)
            else:
                remaining.append(other)
        candidates = remaining
        if any(
            c["label"] != best["label"]
            and (c.get("_exact", False) if best.get("_exact", False) else best["confidence"] - c["confidence"] <= 0.04)
            for c in group
        ):
            ambiguous += 1
        else:
            detections.append({key: value for key, value in best.items() if not key.startswith("_")})
    return {"detections": detections, "ambiguous": ambiguous}
