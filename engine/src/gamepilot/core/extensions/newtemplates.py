"""Bounded in-memory rank template matching; no model files or device actions."""

from __future__ import annotations

import base64
import binascii
import math
import struct
import time

import cv2
import numpy as np

from .template_matching import matching_options, suppress

RANKS = {**{n: str(n) for n in range(3, 11)}, 11: "J", 12: "Q", 13: "K", 14: "A", 17: "2", 20: "小王", 30: "大王"}
MAX_TEMPLATE_BYTES = 64 * 1024
MAX_TOTAL_BYTES = 512 * 1024
MAX_CANDIDATES = 512
MAX_SEARCH_PIXELS = 400_000_000
MATCH_TIMEOUT_SECONDS = 4


def cancelled(cancel):
    if cancel is not None and cancel.is_set():
        raise RuntimeError("Extension template matching cancelled")


def decode_templates(items):
    if not isinstance(items, list) or not 1 <= len(items) <= 64:
        raise ValueError("templates must contain 1–64 templates")
    total = 0
    seen = set()
    result = []
    for item in items:
        if (
            not isinstance(item, dict)
            or not {"id", "rank", "imageBase64", "width", "height"} <= item.keys()
            or item.keys()
            - {
                "id",
                "rank",
                "imageBase64",
                "width",
                "height",
                "mode",
                "matchWidth",
                "matchHeight",
                "regionIds",
                "matching",
            }
        ):
            raise ValueError("Invalid template fields")
        ident, rank, width, height, encoded = (item[k] for k in ("id", "rank", "width", "height", "imageBase64"))
        if not isinstance(ident, str) or not ident or len(ident) > 128 or ident in seen:
            raise ValueError("Invalid or duplicate template id")
        seen.add(ident)
        if type(rank) is not int or rank not in RANKS:
            raise ValueError("Invalid template rank")
        if any(type(v) is not int or not 1 <= v <= 2048 for v in (width, height)) or width * height > 4_000_000:
            raise ValueError("Template image exceeds safe pixel limits")
        if ("matchWidth" in item) != ("matchHeight" in item):
            raise ValueError("Template match dimensions must be paired")
        match_width, match_height = item.get("matchWidth", width), item.get("matchHeight", height)
        if (
            any(type(v) is not int or not 1 <= v <= 8192 for v in (match_width, match_height))
            or match_width * match_height > 16_000_000
        ):
            raise ValueError("Template match dimensions exceed safe pixel limits")
        if not isinstance(encoded, str) or len(encoded) > MAX_TEMPLATE_BYTES:
            raise ValueError("Template exceeds 64 KiB")
        total += len(encoded)
        if total > MAX_TOTAL_BYTES:
            raise ValueError("Templates exceed 512 KiB")
        try:
            raw = base64.b64decode(encoded, validate=True)
        except (ValueError, binascii.Error) as exc:
            raise ValueError("Invalid template base64") from exc
        # Inspect IHDR before decompression: never allocate a claimed huge image.
        if (
            len(raw) < 33
            or raw[:8] != b"\x89PNG\r\n\x1a\n"
            or raw[12:16] != b"IHDR"
            or struct.unpack(">II", raw[16:24]) != (width, height)
        ):
            raise ValueError("Template must be a dimension-matched PNG")
        region_ids = item.get("regionIds")
        if "regionIds" in item:
            if (
                not isinstance(region_ids, list)
                or len(region_ids) > 5
                or any(
                    not isinstance(region, str) or region not in {"hand", "self", "up", "down", "bottom"}
                    for region in region_ids
                )
                or len(set(region_ids)) != len(region_ids)
            ):
                raise ValueError("Invalid template regionIds")
            region_ids = frozenset(region_ids)
        mode = item.get("mode", "color" if rank in {20, 30} else "grayscale")
        if mode not in ("binary", "grayscale", "color"):
            raise ValueError("Invalid template mode")
        # Persisted binary templates now use the requested grayscale matching.
        if mode == "binary":
            mode = "grayscale"
        color = cv2.imdecode(np.frombuffer(raw, dtype=np.uint8), cv2.IMREAD_COLOR)
        if (
            color is None
            or color.shape[:2] != (height, width)
            or float(cv2.cvtColor(color, cv2.COLOR_BGR2GRAY).std()) < 5
        ):
            raise ValueError("Template is empty or lacks visual detail")
        options = matching_options(item["matching"]) if "matching" in item else None
        result.append((ident, rank, color, mode, match_width, match_height, region_ids, options))
    return result


def binary_image(gray, threshold=None):
    if threshold is None:
        threshold = float(np.percentile(gray, 90)) * 0.65
    return cv2.threshold(gray, threshold, 255, cv2.THRESH_BINARY)[1]


def color_matches(template, patch):
    # Correlation alone normalizes per-channel offsets/scales and can confuse
    # the same black/red glyph. Compare actual foreground chroma as well.
    mask = binary_image(cv2.cvtColor(template, cv2.COLOR_BGR2GRAY)) == 0
    if not mask.any():
        return False
    expected = cv2.cvtColor(template, cv2.COLOR_BGR2LAB)[mask, 1:].astype(np.float32).mean(axis=0)
    actual = cv2.cvtColor(patch, cv2.COLOR_BGR2LAB)[mask, 1:].astype(np.float32).mean(axis=0)
    return float(np.max(np.abs(expected - actual))) <= 35


def overlap(a, b):
    ax, ay, aw, ah = a
    bx, by, bw, bh = b
    intersection = max(0, min(ax + aw, bx + bw) - max(ax, bx)) * max(0, min(ay + ah, by + bh) - max(ay, by))
    return intersection / max(1, aw * ah + bw * bh - intersection)


def match_frame(frame, templates, rois, confidence, cancel=None):
    decoded = decode_templates(templates)
    if (
        isinstance(confidence, bool)
        or not isinstance(confidence, (float, int))
        or not math.isfinite(confidence)
        or not 0.5 <= confidence <= 1
    ):
        raise ValueError("Template confidence must be 0.5–1")
    height, width = frame.shape[:2]
    gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
    candidates = []
    pixels = 0
    deadline = time.monotonic() + MATCH_TIMEOUT_SECONDS
    for region_id, rx, ry, rw, rh in rois:
        x, y = int(rx * width), int(ry * height)
        right, bottom = min(width, math.ceil((rx + rw) * width)), min(height, math.ceil((ry + rh) * height))
        crop_gray = gray[y:bottom, x:right]
        crop_color = frame[y:bottom, x:right]
        for ident, rank, original, mode, match_width, match_height, region_ids, options in decoded:
            if region_ids is not None and region_id not in region_ids:
                continue
            crop = crop_gray if mode == "grayscale" else crop_color
            effective_confidence, dedup_iou = options if options is not None else (confidence, 0.3)
            cancelled(cancel)
            if time.monotonic() > deadline:
                raise ValueError("Template matching time budget exceeded; reduce regions/templates")
            tw, th = match_width, match_height
            if tw > crop.shape[1] or th > crop.shape[0]:
                continue
            pixels += crop.shape[0] * crop.shape[1]
            if pixels > MAX_SEARCH_PIXELS:
                raise ValueError("Template matching search budget exceeded; reduce regions/templates")
            template = cv2.resize(original, (tw, th), interpolation=cv2.INTER_LINEAR)
            template_color = template
            if mode == "grayscale":
                template = cv2.cvtColor(template, cv2.COLOR_BGR2GRAY)
            if float(template.std()) < 1:
                continue
            scores = cv2.matchTemplate(crop, template, cv2.TM_CCOEFF_NORMED)
            cancelled(cancel)
            if time.monotonic() > deadline:
                raise ValueError("Template matching time budget exceeded; reduce regions/templates")
            scores = np.nan_to_num(scores, nan=-1, posinf=-1, neginf=-1)
            for _ in range(32):
                _, score, _, point = cv2.minMaxLoc(scores)
                if score < effective_confidence:
                    break
                px, py = point
                if mode == "color" and not color_matches(template_color, crop_color[py : py + th, px : px + tw]):
                    scores[
                        max(0, py - th // 2) : min(scores.shape[0], py + th // 2 + 1),
                        max(0, px - tw // 2) : min(scores.shape[1], px + tw // 2 + 1),
                    ] = -1
                    continue
                candidates.append(
                    {
                        "_dedupIou": dedup_iou,
                        "_exact": bool(
                            score >= 1 - 1e-5 and np.array_equal(template, crop[py : py + th, px : px + tw])
                        ),
                        "label": RANKS[rank],
                        "confidence": min(1.0, float(score)),
                        "regionId": region_id,
                        "templateId": ident,
                        "box": {"x": x + px, "y": y + py, "width": tw, "height": th},
                    }
                )
                if len(candidates) > MAX_CANDIDATES:
                    raise ValueError("Too many template matches; use more specific templates")
                scores[
                    max(0, py - th // 2) : min(scores.shape[0], py + th // 2 + 1),
                    max(0, px - tw // 2) : min(scores.shape[1], px + tw // 2 + 1),
                ] = -1
            else:
                if cv2.minMaxLoc(scores)[1] >= effective_confidence:
                    raise ValueError("Too many template peaks; use more specific templates")
    cancelled(cancel)
    result = suppress(candidates)
    cancelled(cancel)
    if time.monotonic() > deadline:
        raise ValueError("Template matching time budget exceeded; reduce regions/templates")
    return result
