"""Bounded local replay evidence for failed configured arrow observations.

Consumes already encoded RPC images only. Never captures devices or changes a
matching decision; one atomic latest-failure record per map, rate limited in RAM.
"""
from __future__ import annotations

import json
import logging
import threading
import time
from collections import OrderedDict
from datetime import UTC, datetime
from typing import Any

from . import store

LOGGER = logging.getLogger(__name__)
ALGORITHM_VERSION = "fixed-arrow-chroma-symmetric-raster-v2"
MAX_PAYLOAD_BYTES = 4 * 1024 * 1024
MAX_TRACKED_MAPS = 128
MIN_INTERVAL_SECONDS = 5.
FILE_NAME = "perception-failure.json"
_LOCK = threading.Lock()
_LAST_ATTEMPT: OrderedDict[str, float] = OrderedDict()


def record_failure(map_id: str, profile: dict[str, Any], result: dict[str, Any]) -> None:
    """Best effort: persist configured not-found/ambiguous output, never raise."""
    try:
        if result.get("status") not in ("not_found", "ambiguous"):
            return
        target_id = profile.get("activeTargetId")
        targets = [target for target in profile.get("targets", [])
                   if target_id and target.get("id") == target_id]
        if len(targets) != 1 or not targets[0].get("samples"):
            return
        raw_method = result.get("method") == "raw_template"
        images = ((result.get("image"),) if raw_method and "filteredImage" not in result
                  else (result.get("image"), result.get("filteredImage")))
        if any(not isinstance(image, str) or not image.startswith("data:image/png;base64,")
               for image in images):
            return
        reference = targets[0]["samples"][-1]
        reference_image = reference.get("image")
        if (not isinstance(reference_image, str)
                or not reference_image.startswith("data:image/png;base64,")):
            return
        # Bound before JSON serialization too: caller data URLs already own most
        # memory, but there is no reason to allocate another oversized payload.
        if sum(len(image) for image in (*images, reference_image)) > MAX_PAYLOAD_BYTES:
            return
        destination = store.map_directory(map_id) / FILE_NAME
        now = time.monotonic()
        with _LOCK:
            previous = _LAST_ATTEMPT.get(map_id)
            if previous is not None and now - previous < MIN_INTERVAL_SECONDS:
                return
            _LAST_ATTEMPT[map_id] = now
            _LAST_ATTEMPT.move_to_end(map_id)
            while len(_LAST_ATTEMPT) > MAX_TRACKED_MAPS:
                _LAST_ATTEMPT.popitem(last=False)
        payload = {
            "schema_version": 1,
            "algorithm_version": "raw-native-appearance-edges-blur-v2" if raw_method else ALGORITHM_VERSION,
            "method": result.get("method", "chroma_mask"),
            "createdAt": datetime.now(UTC).isoformat(),
            "mapId": map_id,
            "profileRevision": result.get("profileRevision", profile.get("revision")),
            "targetId": target_id,
            "status": result["status"],
            "reason": result.get("reason"),
            "diagnostics": result.get("diagnostics", {}),
            "width": result.get("width"),
            "height": result.get("height"),
            "image": images[0],
            **({"filteredImage": images[1]} if len(images) == 2 else {}),
            "reference": {key: reference[key] for key in
                          ("id", "image", "width", "height", "polygon", "center", "tip")
                          if key in reference},
        }
        encoded = json.dumps(payload, ensure_ascii=False, allow_nan=False).encode("utf-8")
        if len(encoded) > MAX_PAYLOAD_BYTES:
            return
        store._atomic_write(destination, encoded)
    except Exception:
        LOGGER.warning("Unable to save local arrow failure evidence for map=%s", map_id, exc_info=True)
