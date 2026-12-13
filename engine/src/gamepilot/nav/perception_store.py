"""Map-associated versioned perception sidecars with optimistic atomic saves."""
from __future__ import annotations

import hashlib
import json
import os
import threading
import time
import uuid
from contextlib import contextmanager
from typing import Any

from . import store
from .perception_model import MAX_PROFILE_BYTES, empty_profile, integer, validate_device_id, validate_profile

PROFILE_NAME = "perception.json"
_LOCK = threading.RLock()
LOCK_TIMEOUT_SECONDS = 5.0


@contextmanager
def _file_lock(map_id: str | None, device_id: str | None = None):
    """OS-owned advisory lock serializes CAS across local engine processes."""
    path = _directory(map_id, device_id) / ".perception.lock"
    with path.open("a+b") as handle:
        # A fixed byte exists before Windows byte-range locking; never unlink the lock.
        if path.stat().st_size == 0:
            handle.write(b"\0")
            handle.flush()
        deadline = time.monotonic() + LOCK_TIMEOUT_SECONDS
        while True:
            try:
                handle.seek(0)
                if os.name == "nt":
                    import msvcrt
                    msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
                else:
                    import fcntl
                    fcntl.flock(handle.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except OSError as error:
                if time.monotonic() >= deadline:
                    raise ValueError("profile: save lock timed out; retry after other engine finishes") from error
                time.sleep(.01)
        try:
            yield
        finally:
            handle.seek(0)
            if os.name == "nt":
                import msvcrt
                msvcrt.locking(handle.fileno(), msvcrt.LK_UNLCK, 1)
            else:
                import fcntl
                fcntl.flock(handle.fileno(), fcntl.LOCK_UN)


class RevisionConflictError(ValueError):
    """A stale client must reload rather than silently overwrite annotations."""

    def __init__(self, expected: int, actual: int) -> None:
        self.expected_revision = expected
        self.actual_revision = actual
        super().__init__(f"expectedRevision conflict: expected {expected}, current revision {actual}; reload profile")


def _directory(map_id: str | None, device_id: str | None = None):
    if device_id is not None:
        if map_id is not None:
            raise ValueError("profile: ambiguous map and device scope")
        digest = hashlib.sha256(validate_device_id(device_id).encode("utf-8")).hexdigest()
        directory = store.maps_root().parent / "nav-device-perception" / digest
        if directory.parent.is_symlink() or directory.is_symlink():
            raise ValueError("profile: invalid device directory")
        directory.mkdir(parents=True, exist_ok=True)
        return directory
    directory = store.map_directory(map_id)
    if directory.is_symlink() or not (directory / store.META_NAME).is_file():
        raise ValueError("地图不存在")
    return directory


def _load(map_id: str | None, device_id: str | None = None) -> dict[str, Any]:
    path = _directory(map_id, device_id) / PROFILE_NAME
    try:
        with path.open("rb") as handle:
            content = handle.read(MAX_PROFILE_BYTES + 1)
    except FileNotFoundError:
        return empty_profile(map_id, device_id=device_id)
    if len(content) > MAX_PROFILE_BYTES:
        raise ValueError("profile: file byte budget exceeded")
    try:
        raw = json.loads(content)
    except (ValueError, UnicodeError) as error:
        raise ValueError("profile: invalid JSON") from error
    return validate_profile(raw, map_id, device_id=device_id)


def load_profile(map_id: str | None, *, device_id: str | None = None) -> dict[str, Any]:
    with _LOCK:
        return _load(map_id, device_id)


def save_profile(map_id: str | None, expected_revision: object, raw: object, *, device_id: str | None = None) -> dict[str, Any]:
    expected = integer(expected_revision, "expectedRevision")
    profile = validate_profile(raw, map_id, device_id=device_id)
    if profile["revision"] != expected:
        raise ValueError("profile.revision must match expectedRevision")
    with _LOCK, _file_lock(map_id, device_id):
        current = _load(map_id, device_id)
        if current["revision"] != expected:
            raise RevisionConflictError(expected, current["revision"])
        profile["revision"] = integer(expected + 1, "revision")
        content = json.dumps(profile, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode("utf-8")
        if len(content) > MAX_PROFILE_BYTES:
            raise ValueError("profile: file byte budget exceeded")
        path = _directory(map_id, device_id) / PROFILE_NAME
        temporary = path.with_name(f".{uuid.uuid4().hex}.tmp")
        try:
            with temporary.open("xb") as handle:
                handle.write(content)
                handle.flush()
                os.fsync(handle.fileno())
            os.replace(temporary, path)
        finally:
            temporary.unlink(missing_ok=True)
        return profile
