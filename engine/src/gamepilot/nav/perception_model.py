"""Strict, bounded perception profile validation; never infer annotations from legacy maps."""
from __future__ import annotations

import base64
import binascii
import math
import re
import struct
import zlib
from typing import Any

import cv2
import numpy as np

from .model import is_valid_map_id
from .roi import parse_roi

PROFILE_VERSION = 1
MAX_TARGETS = 32
MAX_SAMPLES_PER_TARGET = 8
MAX_SAMPLES = 64
MAX_IMAGE_SIDE = 2048
MAX_IMAGE_PIXELS = 1_048_576
MAX_TOTAL_SAMPLE_PIXELS = 8 * MAX_IMAGE_PIXELS
MAX_PNG_BYTES = 8 * 1_048_576
MAX_PROFILE_BYTES = 32 * 1_048_576
MAX_POLYGON_POINTS = 128
PNG_PREFIX = "data:image/png;base64,"
_ID = re.compile(r"^[A-Za-z0-9_-]{1,128}$")


def integer(raw: object, field: str, minimum: int = 0, maximum: int = 2**53 - 1) -> int:
    if type(raw) is not int or not minimum <= raw <= maximum:
        raise ValueError(f"{field}: expected integer in [{minimum}, {maximum}]")
    return raw


def image_dimensions(width: object, height: object) -> tuple[int, int]:
    w = integer(width, "width", 1, MAX_IMAGE_SIDE)
    h = integer(height, "height", 1, MAX_IMAGE_SIDE)
    if w * h > MAX_IMAGE_PIXELS:
        raise ValueError("image: pixel budget exceeded")
    return w, h


def decode_png(raw: object) -> np.ndarray:
    """Check encoded size and PNG IHDR before allocating the decoded image."""
    if not isinstance(raw, str) or not raw.startswith(PNG_PREFIX):
        raise ValueError("image: expected PNG data URL")
    encoded = raw[len(PNG_PREFIX):]
    if len(encoded) > 4 * ((MAX_PNG_BYTES + 2) // 3):
        raise ValueError("image: encoded byte budget exceeded")
    try:
        data = base64.b64decode(encoded, validate=True)
    except (ValueError, binascii.Error) as error:
        raise ValueError("image: invalid base64") from error
    if len(data) > MAX_PNG_BYTES or len(data) < 33:
        raise ValueError("image: invalid PNG size")
    if data[:8] != b"\x89PNG\r\n\x1a\n" or data[8:16] != b"\x00\x00\x00\rIHDR":
        raise ValueError("image: invalid PNG header")
    w, h = image_dimensions(*struct.unpack(">II", data[16:24]))
    offset, ended, has_pixels = 8, False, False
    while offset + 12 <= len(data):
        length = struct.unpack(">I", data[offset:offset + 4])[0]
        end = offset + 12 + length
        if end > len(data):
            raise ValueError("image: truncated PNG chunk")
        kind = data[offset + 4:offset + 8]
        chunk = data[offset + 4:end - 4]
        checksum = struct.unpack(">I", data[end - 4:end])[0]
        if zlib.crc32(chunk) != checksum or kind in (b"acTL", b"fcTL", b"fdAT"):
            raise ValueError("image: invalid PNG checksum or animated PNG")
        has_pixels |= kind == b"IDAT"
        offset = end
        if kind == b"IEND":
            if length != 0 or offset != len(data):
                raise ValueError("image: invalid PNG ending")
            ended = True
            break
    if not ended or not has_pixels:
        raise ValueError("image: incomplete PNG")
    try:
        image = cv2.imdecode(np.frombuffer(data, np.uint8), cv2.IMREAD_COLOR)
    except cv2.error as error:
        raise ValueError("image: PNG decoding failed") from error
    if image is None or image.shape[:2] != (h, w):
        raise ValueError("image: PNG decoding failed or dimensions mismatch")
    return image


def _object(raw: object, fields: set[str], field: str) -> dict[str, Any]:
    if not isinstance(raw, dict) or set(raw) != fields:
        raise ValueError(f"{field}: expected fields {', '.join(sorted(fields))}")
    return raw


def _id(raw: object, field: str) -> str:
    if not isinstance(raw, str) or not _ID.fullmatch(raw):
        raise ValueError(f"{field}: invalid id")
    return raw


def _point(raw: object, field: str) -> list[float]:
    if not isinstance(raw, list) or len(raw) != 2:
        raise ValueError(f"{field}: expected [x,y]")
    result = []
    for value in raw:
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            raise ValueError(f"{field}: expected finite normalized coordinates")
        if not 0 <= value <= 1 or not math.isfinite(value):
            raise ValueError(f"{field}: coordinate outside [0,1]")
        result.append(float(value))
    return result


def _cross(a: list[float], b: list[float], c: list[float]) -> float:
    return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])


def _intersects(a: list[float], b: list[float], c: list[float], d: list[float]) -> bool:
    ab_c, ab_d, cd_a, cd_b = _cross(a, b, c), _cross(a, b, d), _cross(c, d, a), _cross(c, d, b)
    if ab_c * ab_d < 0 and cd_a * cd_b < 0:
        return True
    for cross, p, q, r in ((ab_c, a, b, c), (ab_d, a, b, d), (cd_a, c, d, a), (cd_b, c, d, b)):
        if abs(cross) < 1e-12 and all(min(p[i], q[i]) <= r[i] <= max(p[i], q[i]) for i in (0, 1)):
            return True
    return False


def _polygon(raw: object, width: int, height: int) -> list[list[float]]:
    if not isinstance(raw, list) or not 3 <= len(raw) <= MAX_POLYGON_POINTS:
        raise ValueError("polygon: expected 3..128 vertices")
    points = [_point(p, "polygon") for p in raw]
    if len({tuple(p) for p in points}) != len(points):
        raise ValueError("polygon: duplicate vertices")
    area = abs(sum(p[0] * q[1] - q[0] * p[1] for p, q in zip(points, points[1:] + points[:1], strict=True))) / 2
    if (area * width * height < 16
            or (max(p[0] for p in points) - min(p[0] for p in points)) * width < 2
            or (max(p[1] for p in points) - min(p[1] for p in points)) * height < 2):
        raise ValueError("polygon: degenerate or subpixel area")
    count = len(points)
    for i in range(count):
        if abs(_cross(points[i - 1], points[i], points[(i + 1) % count])) < 1e-12:
            raise ValueError("polygon: degenerate edge")
        for j in range(i + 1, count):
            if j == i + 1 or (i == 0 and j == count - 1):
                continue
            if _intersects(points[i], points[(i + 1) % count], points[j], points[(j + 1) % count]):
                raise ValueError("polygon: self intersection")
    return points


def validate_device_id(device_id: object) -> str:
    if not isinstance(device_id, str) or not device_id.strip() or len(device_id) > 1024:
        raise ValueError("deviceId: expected non-empty string of at most 1024 characters")
    return device_id


def empty_profile(map_id: str | None, *, device_id: str | None = None) -> dict[str, Any]:
    return {"version": 1, "revision": 0, "mapId": map_id,
            **({"deviceId": validate_device_id(device_id)} if device_id is not None else {}),
            "roi": None, "activeTargetId": None, "targets": []}


def validate_profile(raw: object, map_id: str | None, *, device_id: str | None = None) -> dict[str, Any]:
    fields = {"version", "revision", "mapId", "roi", "activeTargetId", "targets"}
    profile = _object(raw, fields | ({"deviceId"} if device_id is not None else set()), "profile")
    integer(profile["version"], "version", PROFILE_VERSION, PROFILE_VERSION)
    revision = integer(profile["revision"], "revision")
    if device_id is not None:
        if map_id is not None or profile["mapId"] is not None or profile["deviceId"] != validate_device_id(device_id):
            raise ValueError("deviceId: does not match device scope")
    elif not is_valid_map_id(map_id) or profile["mapId"] != map_id:
        raise ValueError("mapId: does not match map")
    roi = profile["roi"]
    if roi is not None:
        if not isinstance(roi, list) or len(roi) != 4:
            raise ValueError("roi: expected [x,y,w,h] or null")
        coordinates = _point(roi[:2], "roi") + _point(roi[2:], "roi")
        x, y, width, height = coordinates
        if width <= 0 or height <= 0 or x + width > 1 or y + height > 1:
            raise ValueError("roi: rectangle must lie inside normalized [0,1] frame")
        try:
            roi = list(parse_roi(coordinates))
        except ValueError as error:
            raise ValueError(f"roi: {error}") from error
    targets = profile["targets"]
    if not isinstance(targets, list) or len(targets) > MAX_TARGETS:
        raise ValueError("targets: count budget exceeded")
    seen: set[str] = set()
    target_ids: set[str] = set()
    result = []
    count = pixels = image_bytes = 0
    for target_raw in targets:
        target = _object(target_raw, {"id", "name", "samples"}, "target")
        target_id = _id(target["id"], "target.id")
        if target_id in seen:
            raise ValueError("id: duplicate id")
        seen.add(target_id)
        target_ids.add(target_id)
        name = target["name"]
        if not isinstance(name, str) or not name.strip() or len(name) > 200:
            raise ValueError("target.name: expected nonempty name up to 200 characters")
        samples_raw = target["samples"]
        if not isinstance(samples_raw, list) or len(samples_raw) > MAX_SAMPLES_PER_TARGET:
            raise ValueError("samples: count budget exceeded")
        samples = []
        for sample_raw in samples_raw:
            sample = _object(sample_raw, {"id", "image", "width", "height", "polygon", "center", "tip"}, "sample")
            sample_id = _id(sample["id"], "sample.id")
            if sample_id in seen:
                raise ValueError("id: duplicate id")
            seen.add(sample_id)
            w, h = image_dimensions(sample["width"], sample["height"])
            count += 1
            pixels += w * h
            image_bytes += len(sample["image"]) if isinstance(sample["image"], str) else 0
            if count > MAX_SAMPLES or pixels > MAX_TOTAL_SAMPLE_PIXELS or image_bytes > MAX_PROFILE_BYTES - 262_144:
                raise ValueError("samples: aggregate budget exceeded")
            image = decode_png(sample["image"])
            if image.shape[:2] != (h, w):
                raise ValueError("sample: image dimensions mismatch")
            polygon = _polygon(sample["polygon"], w - 1, h - 1)
            center, tip = _point(sample["center"], "center"), _point(sample["tip"], "tip")
            if cv2.pointPolygonTest(np.array(polygon, np.float32), tuple(center), False) < 0:
                raise ValueError("center: must lie inside polygon")
            if math.hypot((center[0] - tip[0]) * (w - 1), (center[1] - tip[1]) * (h - 1)) < 2:
                raise ValueError("direction: center to tip must span at least two pixels")
            samples.append({**sample, "polygon": polygon, "center": center, "tip": tip})
        result.append({"id": target_id, "name": name, "samples": samples})
    active = profile["activeTargetId"]
    if active is not None and (not isinstance(active, str) or active not in target_ids):
        raise ValueError("activeTargetId: target does not exist")
    return {"version": 1, "revision": revision, "mapId": map_id,
            **({"deviceId": device_id} if device_id is not None else {}),
            "roi": roi, "activeTargetId": active, "targets": result}
