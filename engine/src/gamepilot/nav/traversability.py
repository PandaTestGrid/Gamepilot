"""Explicit human-marked walkable rectangles; image appearance never grants access."""
from __future__ import annotations

from collections.abc import Mapping
from typing import TypedDict

import numpy as np

MAX_REGIONS = 500


class WalkableRegion(TypedDict):
    x: int
    y: int
    width: int
    height: int


def _region(raw: object, width: int, height: int) -> WalkableRegion:
    keys = {"x", "y", "width", "height"}
    if not isinstance(raw, Mapping) or set(raw) != keys or any(type(raw[key]) is not int for key in keys):
        raise ValueError("可通行区域必须为整数像素矩形 {x,y,width,height}")
    x, y, w, h = (raw[key] for key in ("x", "y", "width", "height"))
    if x < 0 or y < 0 or w <= 0 or h <= 0 or x + w > width or y + h > height:
        raise ValueError("可通行区域必须为地图内的正矩形")
    return {"x": x, "y": y, "width": w, "height": h}


def parse_regions(raw: object, width: int, height: int, *, strict: bool = False) -> list[WalkableRegion]:
    """Strict writes fail atomically; tolerant reads discard invalid areas, never clamp."""
    if not isinstance(raw, list):
        if strict:
            raise ValueError("walkableRegions 必须是矩形列表")
        return []
    if strict and len(raw) > MAX_REGIONS:
        raise ValueError("可通行区域最多 500 个")
    result: list[WalkableRegion] = []
    for item in raw[:MAX_REGIONS]:
        try:
            result.append(_region(item, width, height))
        except ValueError:
            if strict:
                raise
    return result


def walkable_mask(regions: list[WalkableRegion], width: int, height: int) -> np.ndarray:
    """Union half-open rectangles; every unmarked pixel stays blocked."""
    validated = parse_regions(regions, width, height, strict=True)
    mask = np.zeros((height, width), dtype=np.bool_)
    for region in validated:
        x, y, w, h = (region[key] for key in ("x", "y", "width", "height"))
        mask[y : y + h, x : x + w] = True
    return mask
