"""Bounded content-keyed validation/thumbnail cache; never retain source images."""

from __future__ import annotations

import base64
import hashlib
import threading
from collections import OrderedDict

import cv2
import numpy as np

from . import training_dataset

# Only digests, original dimensions and small JPEG previews are retained, not
# data URLs or decoded full-resolution arrays. Annotation metadata is never cached.
_MAX_BYTES = 4 * 1024 * 1024
_MAX_ENTRIES = 64
_CACHE: OrderedDict[str, training_dataset._SampleImage] = OrderedDict()
_LOCK = threading.RLock()


def inspect(data: str) -> training_dataset._SampleImage:
    if not data.startswith("data:image/") or ";base64," not in data:
        raise ValueError("标注 image 必须是有效图片 data URL")
    key = hashlib.sha256(data.encode("utf-8")).hexdigest()
    with _LOCK:
        cached = _CACHE.get(key)
        if cached is not None:
            _CACHE.move_to_end(key)
            return cached
    try:
        image = cv2.imdecode(
            np.frombuffer(base64.b64decode(data.partition(",")[2], validate=True), np.uint8), cv2.IMREAD_COLOR
        )
    except (ValueError, cv2.error):
        image = None
    if image is None:
        raise ValueError("标注 image 无法解码")
    height, width = image.shape[:2]
    longest = max(width, height)
    if longest > training_dataset.SAMPLE_MAX_SIDE:
        scale = training_dataset.SAMPLE_MAX_SIDE / longest
        image = cv2.resize(image, (max(1, round(width * scale)), max(1, round(height * scale))),
                           interpolation=cv2.INTER_AREA)
    ok, encoded = cv2.imencode(".jpg", image, [int(cv2.IMWRITE_JPEG_QUALITY), training_dataset.SAMPLE_JPEG_QUALITY])
    if not ok:
        raise ValueError("标注图片编码失败")
    preview = training_dataset._SampleImage(
        "data:image/jpeg;base64," + base64.b64encode(encoded.tobytes()).decode("ascii"), width, height
    )
    with _LOCK:
        _CACHE[key] = preview
        _CACHE.move_to_end(key)
        while len(_CACHE) > _MAX_ENTRIES or sum(len(item.data_url) for item in _CACHE.values()) > _MAX_BYTES:
            _CACHE.popitem(last=False)
    return preview
