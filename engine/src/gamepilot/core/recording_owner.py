"""Structural contract shared by device and recording-only media owners."""

from __future__ import annotations

import sqlite3
import threading
from typing import Any, Protocol


class RecordingOwner(Protocol):
    _recording_lock: threading.RLock
    _recordings_closed: bool
    _recordings_dir: str | None
    _recording_id: str | None
    _recording_db: sqlite3.Connection | None

    def _recording_path(self, recording_id: str) -> str: ...

    def _recording_summary(self, db: sqlite3.Connection, recording_id: str) -> dict[str, Any]: ...

    def _frame_payload(self, item: tuple[int, bytes, int, int, float], requested: int) -> dict[str, Any]: ...

    def open_annotation_project(self, path: str) -> dict[str, Any]: ...
