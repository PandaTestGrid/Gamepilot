"""Bounded local replay for explicit no-input localization probes only."""
from __future__ import annotations

import base64
import json
import logging
import threading
import time
from collections import OrderedDict
from dataclasses import asdict
from datetime import UTC, datetime
from typing import Any

import cv2
import numpy as np

from . import store
from .tracking import TrackingConfig

LOGGER = logging.getLogger(__name__)
FILE_NAME = 'localization-probe.json'
MAX_BYTES = 4 * 1024 * 1024
MAX_CROP_PIXELS = 1_048_576
MAX_MAPS = 128
MIN_INTERVAL = 5.
_LOCK = threading.Lock()
_LAST_ATTEMPT: OrderedDict[str, float] = OrderedDict()


def record_probe(map_id: str, config: TrackingConfig, frame: Any,
                 map_image: np.ndarray, result: dict[str, Any]) -> None:
    """Save only the same native ROI used by the probe; never raise or capture.

    The referenced map is NOT copied. Its file stamp detects later edits, and
    replay must reject a changed source instead of implying immutable evidence.
    """
    try:
        image = frame.image
        if (not isinstance(image, np.ndarray) or image.dtype != np.uint8 or image.ndim not in (2, 3)
                or not isinstance(map_image, np.ndarray) or map_image.ndim not in (2, 3)):
            return
        height, width = image.shape[:2]
        x, y, w, h = config.roi
        left, top = round(x * width), round(y * height)
        right, bottom = round((x + w) * width), round((y + h) * height)
        if min(right - left, bottom - top) <= 0 or (right - left) * (bottom - top) > MAX_CROP_PIXELS:
            return
        directory = store.map_directory(map_id)
        stamp = (directory / store.IMAGE_NAME).stat()
        now = time.monotonic()
        with _LOCK:
            previous = _LAST_ATTEMPT.get(map_id)
            if previous is not None and now - previous < MIN_INTERVAL:
                return
            _LAST_ATTEMPT[map_id] = now
            _LAST_ATTEMPT.move_to_end(map_id)
            while len(_LAST_ATTEMPT) > MAX_MAPS:
                _LAST_ATTEMPT.popitem(last=False)
        ok, png = cv2.imencode('.png', image[top:bottom, left:right])
        if not ok or png.nbytes > (MAX_BYTES * 3 // 4) - 8192:
            return
        original = asdict(config)
        original['minScore'] = original.pop('min_score')
        replay = {**original, 'roi': [0., 0., 1., 1.]}
        # Explicit allowlist prevents accidental capture of full frames or input
        # state if the RPC gains more fields. Rejections never gain coordinates.
        observed = {key: result[key] for key in ('found', 'reason', 'diagnostics', 'frameTs', 'frameAgeMs') if key in result}
        if result.get('found') is True:
            observed.update({key: result[key] for key in ('x', 'y', 'score') if key in result})
        payload = {
            'schemaVersion': 1, 'algorithmVersion': 'fixed-north-masked-zncc-v1',
            'createdAt': datetime.now(UTC).isoformat(), 'mapId': map_id,
            'mapSource': {'file': store.IMAGE_NAME, 'sizeBytes': stamp.st_size,
                          'mtimeNs': stamp.st_mtime_ns, 'width': int(map_image.shape[1]),
                          'height': int(map_image.shape[0])},
            'frameTs': frame.ts, 'frameIndex': frame.index,
            'frameSize': [width, height], 'cropRect': [left, top, right - left, bottom - top],
            'originalTracking': original, 'replayTracking': replay,
            'cropImage': 'data:image/png;base64,' + base64.b64encode(png).decode('ascii'),
            'result': observed,
        }
        encoded = json.dumps(payload, ensure_ascii=False, allow_nan=False).encode('utf-8')
        if len(encoded) <= MAX_BYTES:
            store._atomic_write(directory / FILE_NAME, encoded)
    except Exception:
        # No image bytes, config, user identifiers or exception text in logs.
        LOGGER.warning('Unable to save local localization probe evidence')
