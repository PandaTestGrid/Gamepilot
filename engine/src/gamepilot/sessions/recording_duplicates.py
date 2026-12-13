"""Read-only duplicate candidates from a finished disk recording."""

from __future__ import annotations

import contextlib
import sqlite3
from io import BytesIO
from pathlib import Path
from typing import TYPE_CHECKING, Any

import numpy as np
from PIL import Image

if TYPE_CHECKING:
    from ..core.recording_owner import RecordingOwner

# A fixed RGB grid makes differently sized captures comparable at bounded cost.
_SAMPLE_SIZE = (64, 64)


def validate_threshold(threshold: object) -> float:
    """Require a finite JSON number in [0, 1], without bool/string coercion."""
    if isinstance(threshold, bool) or not isinstance(threshold, (int, float)) or not 0 <= threshold <= 1:
        raise ValueError("threshold 必须是 0 到 1 之间的有限数字")
    return float(threshold)


def _small_rgb(jpeg: bytes) -> np.ndarray:
    with Image.open(BytesIO(jpeg)) as image:
        return np.asarray(image.convert("RGB").resize(_SAMPLE_SIZE, Image.Resampling.BILINEAR), dtype=np.int16)


def find_duplicates(session: RecordingOwner, recording_id: str, threshold: float) -> dict[str, Any]:
    """Compare ascending indices with the last retained frame; never mutate storage.

    scanned includes every visited row, including undecodable images. A bad image
    is always retained and breaks the comparison chain: the next valid frame is
    retained too, because its immediately preceding retained image is unknown.
    """
    threshold = validate_threshold(threshold)
    if not isinstance(recording_id, str) or not recording_id:
        raise ValueError("无效的 recordingId")
    indices: list[int] = []
    scanned = 0
    previous: np.ndarray | None = None
    # Match the existing storage lifetime lock so deletion/close cannot race this scan.
    with session._recording_lock:
        if session._recordings_closed:
            raise RuntimeError("会话已关闭，不能扫描录屏")
        if recording_id == session._recording_id:
            raise RuntimeError("录制中不能扫描重复帧")
        path = session._recording_path(recording_id)
        # mode=ro guarantees this operation cannot create or modify a recording.
        with contextlib.closing(sqlite3.connect(Path(path).as_uri() + "?mode=ro", uri=True)) as db:
            for index, jpeg in db.execute("SELECT idx, jpeg FROM frames ORDER BY idx"):
                scanned += 1
                try:
                    current = _small_rgb(jpeg)
                except (OSError, ValueError, TypeError, SyntaxError, Image.DecompressionBombError, Image.DecompressionBombWarning):
                    previous = None
                    continue
                if previous is not None:
                    # At 1 require actual grid equality, not floating-point rounding.
                    duplicate = (
                        np.array_equal(previous, current)
                        if threshold == 1
                        else 1.0 - float(np.abs(current - previous).mean()) / 255.0 >= threshold
                    )
                    if duplicate:
                        indices.append(index)
                        continue
                previous = current
    return {"indices": indices, "scanned": scanned}
