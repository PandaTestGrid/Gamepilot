"""Single-entry native source cache for repeated walkability previews.

Only immutable source pixels and coverage are cached, never editable masks or
revisions. Callers hold store._LOCK, including while filling the cache.
"""
from __future__ import annotations

from pathlib import Path

import numpy as np

from . import map_coverage, model, store
from .model import NavMap

# One maximum-size map (BGR + boolean coverage); do not retain multiple maps.
MAX_CACHE_BYTES = 512 * 1024 * 1024
_cached: tuple[object, np.ndarray, np.ndarray] | None = None


def _identity(path: Path) -> tuple[int, int, int, int] | None:
    try:
        stat = path.stat()
    except FileNotFoundError:
        return None
    return stat.st_mtime_ns, stat.st_ctime_ns, stat.st_size, stat.st_ino


def _key(directory: Path) -> tuple[Path, object, object]:
    return (directory.resolve(), _identity(directory / store.IMAGE_NAME),
            _identity(directory / map_coverage.COVERAGE_NAME))


def load(map_id: str) -> tuple[NavMap, np.ndarray, np.ndarray]:
    """Read current metadata, reusing pixels only while both files are unchanged."""
    global _cached
    directory = store.map_directory(map_id)
    key = _key(directory)
    if _cached is not None and _cached[0] == key:
        _, image, coverage = _cached
        navmap = store._read_meta(directory, map_id)
        height, width = image.shape[:2]
        if (navmap.width, navmap.height) != (width, height):
            navmap.width, navmap.height = width, height
            navmap.waypoints = model.clamp_waypoints(navmap.waypoints, width, height)
        return navmap, image, coverage
    # Drop stale/other-map pixels before allocating a new full-size source.
    _cached = None
    navmap, image = store.load_map(map_id)
    coverage = map_coverage.load(directory, image)
    if image.nbytes + coverage.nbytes <= MAX_CACHE_BYTES and key == _key(directory):
        image.flags.writeable = False
        coverage.flags.writeable = False
        _cached = key, image, coverage
    return navmap, image, coverage
