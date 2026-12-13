"""Bounded repair of small enclosed unknown holes inside confirmed ground."""
from __future__ import annotations

import math
from collections.abc import Mapping, Sequence
from typing import Any

import cv2
import numpy as np

from .forward_route_palette import keys_match, literal_ground_keys, pixel_codes
from .forward_route_types import Rect

MAX_RADIUS = 5
MAX_DEPTH_SPREAD = 0.08


def _radius(width: int, height: int, bottom: int) -> int:
    """Near pixels can cover a larger footprint, so the allowed hole size grows towards the image bottom."""
    return max(1, min(MAX_RADIUS, math.floor(width * (0.0015 + 0.003 * bottom / height) + 0.5)))


def _candidate_components(unknown: np.ndarray) -> tuple[list[tuple[int, int, int, int, int]], np.ndarray]:
    """Small unknown components not touching the border (``(label, left, top, width, height)``) and the label image."""
    height, width = unknown.shape
    count, labels, stats, _ = cv2.connectedComponentsWithStats(unknown.view(np.uint8), connectivity=4)
    found = []
    for label in range(1, count):
        left, top, w, h, area = (int(v) for v in stats[label])
        if left == 0 or top == 0 or left + w >= width or top + h >= height:
            continue
        radius = _radius(width, height, top + h - 1)
        if area > radius * radius * 3 or w > radius * 2 + 1 or h > radius * 2 + 1:
            continue
        found.append((label, left, top, w, h))
    return found, labels


def _inspect(seed: int, unknown: np.ndarray, ground: np.ndarray, depth: np.ndarray, rows: np.ndarray, cols: np.ndarray,
             exclusions: Sequence[Rect]) -> tuple[list[int], int] | None:
    """Breadth-first walk of one component (same visiting order as the TS planner). Returns the member
    pixels and the boundary ground pixel, or ``None`` when the hole is not an enclosed, depth-flat speck."""
    height, width = unknown.shape
    queue = [seed]
    seen = {seed}
    enclosed, boundary = True, -1
    low, high = math.inf, -math.inf
    for i in queue:
        x, y = i % width, i // width
        if any(x / width < hi and (x + 1) / width > lo and y / height < bottom and (y + 1) / height > top
               for lo, top, hi, bottom in exclusions):
            enclosed = False
        neighbours = [i - 1 if x > 0 else -1, i + 1 if x < width - 1 else -1,
                      i - width if y > 0 else -1, i + width if y < height - 1 else -1]
        for j in (i, *neighbours):
            if j < 0:
                continue
            d = float(depth[rows[j // width], cols[j % width]])
            if not math.isfinite(d) or d < 0 or d > 1:
                enclosed = False
            else:
                low, high = min(low, d), max(high, d)
        for j in neighbours:
            if j < 0:
                continue
            if unknown[j // width, j % width]:
                if j not in seen:
                    seen.add(j)
                    queue.append(j)
            elif not ground[j // width, j % width]:
                enclosed = False
            else:
                boundary = j
    if not enclosed or boundary < 0 or high - low > MAX_DEPTH_SPREAD:
        return None
    return queue, boundary


def repair_ground_holes(rgba: np.ndarray, classes: Sequence[Mapping[str, Any]], depth: np.ndarray,
                        ground_classes: Sequence[str], exclusions: Sequence[Rect]) -> np.ndarray:
    """Fill small unknown (alpha 0) holes that are fully enclosed by ground pixels.

    A hole is repaired only when it is 4-connected, does not touch the image border or a manual exclusion,
    has valid and flat depth (spread <= 0.08 around it), is bounded by ground on every side (no obstacle or
    other class neighbour) and is smaller than a radius that grows with its image row. Repaired pixels take
    the colour of a bordering ground pixel; explicit classes are never changed and repaired pixels are never
    used as evidence for other holes. Returns ``rgba`` itself when nothing changed, else a modified copy
    (the input is never mutated). Unusable buffers are returned unchanged.
    """
    if rgba.ndim != 3 or rgba.shape[2] != 4 or depth.ndim != 2 or min(depth.shape) < 1 or min(rgba.shape[:2]) < 1:
        return rgba
    height, width = rgba.shape[:2]
    dh, dw = depth.shape
    ground = keys_match(pixel_codes(rgba), literal_ground_keys(classes, ground_classes, trim=True))
    unknown = rgba[:, :, 3] == 0
    if not unknown.any():
        return rgba
    candidates, labels = _candidate_components(unknown)
    rows = np.minimum(dh - 1, np.floor((np.arange(height) + 0.5) / height * dh)).astype(np.intp)
    cols = np.minimum(dw - 1, np.floor((np.arange(width) + 0.5) / width * dw)).astype(np.intp)
    output: np.ndarray | None = None
    for label, left, top, w, h in candidates:
        window = labels[top:top + h, left:left + w] == label
        first = int(np.argmax(window))
        seed = (top + first // w) * width + left + first % w
        verdict = _inspect(seed, unknown, ground, depth, rows, cols, exclusions)
        if verdict is None:
            continue
        members, boundary = verdict
        if output is None:
            output = rgba.copy()
        flat = output.reshape(-1, 4)
        flat[members] = rgba.reshape(-1, 4)[boundary]
    return rgba if output is None else output
