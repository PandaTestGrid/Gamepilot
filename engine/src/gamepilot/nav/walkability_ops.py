"""Bounded native-pixel vector edits and protected candidate classification."""
from __future__ import annotations

import math
from typing import Any

import cv2
import numpy as np

from . import walkability_candidate, walkability_filters

MAX_REGION_PIXELS = 16_000_000


def integer(value: Any, name: str, low: int, high: int) -> int:
    if type(value) not in (int, float) or not low <= value <= high or not math.isfinite(value) or int(value) != value:
        raise ValueError(f"{name} 必须是 {low}..{high} 的整数")
    return int(value)


def rectangle(raw: Any, width: int, height: int) -> tuple[int, int, int, int]:
    if not isinstance(raw, dict):
        raise ValueError("region 必须是矩形对象")
    x = integer(raw.get("x"), "x", 0, width - 1)
    y = integer(raw.get("y"), "y", 0, height - 1)
    w = integer(raw.get("width"), "width", 1, width - x)
    h = integer(raw.get("height"), "height", 1, height - y)
    if w * h > MAX_REGION_PIXELS:
        raise ValueError("区域超过 1600 万像素，请分区处理")
    return x, y, w, h


def apply(mask: np.ndarray, locks: np.ndarray, coverage: np.ndarray, image: np.ndarray,
          operations: Any, candidate: Any) -> None:
    height, width = mask.shape
    if candidate is not None:
        if not isinstance(candidate, dict):
            raise ValueError("candidate 必须是对象")
        # Explicit selections remain bounded; omitted region means the whole map,
        # classified internally in small native-resolution tiles, never resized.
        region = rectangle(candidate["region"], width, height) if "region" in candidate else (0, 0, width, height)
        threshold = integer(candidate.get("walkableThreshold", 96), "walkableThreshold", 0, 255)
        walkability_candidate.classify(mask, locks, coverage, image, region, candidate, threshold)
    if operations is None:
        operations = []
    if not isinstance(operations, list) or len(operations) > 256:
        raise ValueError("operations 最多 256 项")
    point_count = 0
    pixel_budget = 0
    for operation in operations:
        if not isinstance(operation, dict):
            raise ValueError("操作必须是对象")
        # Filters have no paint state/source and must see all preceding edits.
        if operation.get("kind") == "filter":
            region = rectangle(operation["region"], width, height) if "region" in operation else None
            walkability_filters.apply(mask, locks, coverage, operation.get("config"), region=region)
            continue
        state = integer(operation.get("state"), "state", 0, 2)
        source = operation.get("source", "manual")
        if source not in ("manual", "ai"):
            raise ValueError("source 必须是 manual 或 ai")
        kind = operation.get("kind")
        if kind == "rect":
            x, y, w, h = rectangle(operation, width, height)
            selection = np.ones((h, w), dtype=np.uint8)
        elif kind in ("polygon", "stroke"):
            points = operation.get("points")
            if not isinstance(points, list) or len(points) < (3 if kind == "polygon" else 1):
                raise ValueError("操作点数不足")
            point_count += len(points)
            if point_count > 4096:
                raise ValueError("操作点数超过 4096")
            coordinates = []
            for point in points:
                if not isinstance(point, dict):
                    raise ValueError("点必须是对象")
                coordinates.append((integer(point.get("x"), "x", 0, width-1), integer(point.get("y"), "y", 0, height-1)))
            radius = integer(operation.get("radius", 1), "radius", 1, 256) if kind == "stroke" else 0
            array = np.asarray(coordinates, dtype=np.int32)
            x, y = np.maximum(0, array.min(axis=0)-radius)
            right, bottom = np.minimum((width-1, height-1), array.max(axis=0)+radius)
            x, y, w, h = int(x), int(y), int(right-x+1), int(bottom-y+1)
            if w*h > MAX_REGION_PIXELS:
                raise ValueError("操作区域超过 1600 万像素")
            selection = np.zeros((h, w), dtype=np.uint8)
            local = array - (x, y)
            if kind == "polygon":
                cv2.fillPoly(selection, [local], 1)
            else:
                cv2.polylines(selection, [local], False, 1, radius*2)
                for px, py in local:
                    cv2.circle(selection, (int(px), int(py)), radius, 1, -1)
        else:
            raise ValueError("未知的遮罩操作")
        pixel_budget += w*h
        if pixel_budget > 64_000_000:
            raise ValueError("累计操作区域超过 6400 万像素，请分批保存")
        roi = np.s_[y:y+h, x:x+w]
        selected = selection.astype(bool)
        if source == "ai":
            selected &= ~locks[roi]
        mask[roi][selected] = state
        if source == "manual":
            locks[roi][selected] = True
        mask[roi][~coverage[roi]] = 0
