"""Strict policy-facing boundary around the legacy tolerant facing parser."""
from __future__ import annotations

from .facing import MAX_RADIUS, MIN_RADIUS
from .follow_config import number, roi
from .walkability_ops import integer


def validate_facing(raw: object) -> None:
    if not isinstance(raw, dict):
        raise ValueError("facing 必须是对象")
    allowed = {"color", "radius", "offset", "clockwise", "tolerance", "min_area", "roi",
               "arrowRoi", "anchor", "roiPolygon", "polygon"}
    if raw.keys() - allowed:
        raise ValueError("facing 含未知字段")
    roi(raw.get("roi"))
    for name, low, high in (("radius", MIN_RADIUS, MAX_RADIUS), ("offset", -180, 180)):
        if name in raw:
            number(raw[name], "facing." + name, low, high)
    for name, low, high in (("tolerance", 1, 200), ("min_area", 4, 5000)):
        if name in raw:
            if type(raw[name]) is not int:
                raise ValueError("facing." + name + " 必须是整数")
            integer(raw[name], "facing." + name, low, high)
    if "clockwise" in raw and type(raw["clockwise"]) is not bool:
        raise ValueError("facing.clockwise 必须是布尔值")
    if raw.get("color") is not None:
        color = raw["color"]
        if not isinstance(color, (list, tuple)) or len(color) != 3:
            raise ValueError("facing.color 必须为 RGB")
        for value in color:
            if type(value) is not int:
                raise ValueError("facing.color 必须是整数")
            integer(value, "facing.color", 0, 255)
    if raw.get("arrowRoi") is not None:
        roi(raw["arrowRoi"])
    if raw.get("anchor") is not None:
        _point(raw["anchor"])
    if "polygon" in raw and "roiPolygon" in raw:
        raise ValueError("facing 不能同时包含 polygon/roiPolygon")
    polygon = raw.get("roiPolygon", raw.get("polygon"))
    if polygon is not None:
        if not isinstance(polygon, (list, tuple)) or not 3 <= len(polygon) <= 256:
            raise ValueError("facing.roiPolygon 必须包含 3..256 个点")
        for point in polygon:
            _point(point)


def _point(raw: object) -> None:
    if not isinstance(raw, (list, tuple)) or len(raw) != 2:
        raise ValueError("facing 点必须为 [x,y]")
    for value in raw:
        number(value, "facing 点", 0, 1)
