"""Grouped walkable decision for semantic (probabilities) and YOLOE (instance masks).

Per-pixel `max softmax >= conf` fails when ground is split over several similar
classes (floor/road/grass/earth...): each class is weak, so the threshold has to be
dropped to ~0.01 and the surface turns into speckle. Here the walkable classes are
summed into one group and compared against the summed rest; the winning group then
names the pixel by its best class. Optional temporal mean and mask clean-up remove
what is left of the single-frame flicker.
"""
from __future__ import annotations

import time
from collections import deque
from dataclasses import dataclass
from typing import Any

import cv2
import numpy as np

DEFAULTS: dict[str, Any] = {"floor": .1, "ratio": 1.0, "frames": 1, "key": "", "hole": .012, "connected": False, "blockConf": .25}
MAX_GAP_SECONDS = 1.5
MAX_HOLE_COMPONENTS = 400
SURROUND_MIN = .65


@dataclass(frozen=True)
class WalkableOptions:
    classes: tuple[str, ...]
    floor: float = .1       # minimal summed walkable probability
    ratio: float = 1.0      # rest wins when rest >= walkable * ratio
    frames: int = 1         # temporal mean window (1 = off)
    key: str = ""           # temporal state owner (device)
    hole: float = .012      # max image fraction of an enclosed non-walkable patch to fill (0 = off)
    connected: bool = False  # drop walkable regions not connected to the bottom edge
    block_conf: float = .25  # YOLOE: blocked instances need at least this confidence


def parse(value: Any) -> WalkableOptions | None:
    if not value:
        return None
    merged = {**DEFAULTS, **value}
    return WalkableOptions(tuple(merged["classes"]), float(merged["floor"]), float(merged["ratio"]), int(merged["frames"]),
                           str(merged["key"]), float(merged["hole"]), bool(merged["connected"]), float(merged["blockConf"]))


def walkable_ids(labels: list[str], names: tuple[str, ...]) -> list[int]:
    wanted = {name.strip().lower() for name in names}
    return [index for index, label in enumerate(labels) if label.strip().lower() in wanted]


class TemporalMean:
    """Per-key ring of recent probability maps; resets on size change or a long gap."""

    def __init__(self) -> None:
        self._state: dict[str, tuple[float, deque[tuple[np.ndarray, np.ndarray]]]] = {}

    def push(self, key: str, frames: int, walk: np.ndarray, rest: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
        if frames <= 1:
            self._state.pop(key, None)
            return walk, rest
        now = time.monotonic()
        stamp, ring = self._state.get(key, (now, deque()))
        if now - stamp > MAX_GAP_SECONDS or (ring and ring[-1][0].shape != walk.shape):
            ring = deque()
        ring.append((walk, rest))
        while len(ring) > frames:
            ring.popleft()
        self._state[key] = (now, ring)
        return np.mean([item[0] for item in ring], axis=0), np.mean([item[1] for item in ring], axis=0)


def classify(probs: np.ndarray, walk_ids: list[int], options: WalkableOptions, conf: float, size: tuple[int, int],
             temporal: TemporalMean | None = None) -> np.ndarray:
    """probs: softmax [C,h,w] at model resolution -> int16 class map [H,W] (-1 = unknown)."""
    classes = probs.shape[0]
    is_walk = np.zeros(classes, bool)
    is_walk[walk_ids] = True
    rest_ids = np.flatnonzero(~is_walk)
    walk_ids_arr = np.flatnonzero(is_walk)
    walk_sum, rest_sum = probs[is_walk].sum(axis=0), probs[~is_walk].sum(axis=0)
    if temporal is not None:
        walk_sum, rest_sum = temporal.push(options.key, options.frames, walk_sum, rest_sum)
    height, width = size
    walk_p = cv2.resize(walk_sum, (width, height), interpolation=cv2.INTER_LINEAR)
    rest_p = cv2.resize(rest_sum, (width, height), interpolation=cv2.INTER_LINEAR)
    walk_id = cv2.resize(walk_ids_arr[probs[is_walk].argmax(axis=0)].astype(np.int16), (width, height), interpolation=cv2.INTER_NEAREST)
    rest_id = (cv2.resize(rest_ids[probs[~is_walk].argmax(axis=0)].astype(np.int16), (width, height), interpolation=cv2.INTER_NEAREST)
               if rest_ids.size else np.full((height, width), -1, np.int16))
    walk = (walk_p >= options.floor) & (rest_p < walk_p * options.ratio)
    class_map = np.where(rest_p >= conf, rest_id, -1).astype(np.int16)
    class_map[walk] = walk_id[walk]
    return clean(class_map, walk, walk_id, options)


def classify_instances(walk_p: np.ndarray, block_p: np.ndarray, walk_id: np.ndarray, block_id: np.ndarray,
                      options: WalkableOptions, temporal: TemporalMean | None = None) -> np.ndarray:
    """YOLOE: walk_p/block_p are 0..1 coverage of walkable / blocked instances at image size.

    Walkable instances keep the low request conf; blocked ones were already held to
    blockConf, so low-confidence obstacle stamps no longer break the ground into patches.
    """
    if temporal is not None:
        walk_p, block_p = temporal.push(options.key, options.frames, walk_p, block_p)
    block = block_p >= .5
    walk = (walk_p >= .5) & ~block
    class_map = np.full(walk.shape, -1, np.int16)
    class_map[block] = block_id[block]
    class_map[walk] = walk_id[walk]
    return clean(class_map, walk, walk_id, options, protect=block)


def clean(class_map: np.ndarray, walk: np.ndarray, walk_id: np.ndarray, options: WalkableOptions,
          protect: np.ndarray | None = None) -> np.ndarray:
    height, width = walk.shape
    mask = walk.astype(np.uint8)
    size = max(3, round(width * .012)) | 1
    closed = cv2.morphologyEx(mask, cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (size, size)))
    if options.hole > 0:
        closed = _fill_holes(closed, int(options.hole * height * width))
    added = (closed == 1) & ~walk
    if protect is not None:
        added &= ~protect  # real blocked pixels are never overwritten
    class_map[added] = walk_id[added]
    if options.connected:
        _, labels = cv2.connectedComponents(closed, connectivity=8)
        bottom = set(np.unique(labels[max(0, height - max(2, height // 20)):, :]).tolist()) - {0}
        class_map[(closed == 1) & ~np.isin(labels, list(bottom))] = -1
    return class_map


def _fill_holes(mask: np.ndarray, limit: int) -> np.ndarray:
    """Fill small non-walkable patches that are enclosed by walkable pixels."""
    if limit < 1:
        return mask
    height, width = mask.shape
    count, labels, stats, _ = cv2.connectedComponentsWithStats((mask == 0).astype(np.uint8), connectivity=8)
    kernel = np.ones((3, 3), np.uint8)
    out = mask.copy()
    small = [i for i in range(1, count) if stats[i, cv2.CC_STAT_AREA] <= limit]
    for index in sorted(small, key=lambda i: stats[i, cv2.CC_STAT_AREA])[:MAX_HOLE_COMPONENTS]:
        x, y, w, h, _area = stats[index]
        if x == 0 or y == 0 or x + w >= width or y + h >= height:
            continue  # touches the image border: not enclosed
        box = (slice(y - 1, y + h + 1), slice(x - 1, x + w + 1))
        component = labels[box] == index
        ring = cv2.dilate(component.astype(np.uint8), kernel).astype(bool) & ~component
        if ring.any() and float(mask[box][ring].mean()) >= SURROUND_MIN:
            out[box][component] = 1
    return out
