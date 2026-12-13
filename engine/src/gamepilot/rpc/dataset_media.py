"""Managed, recording-only dataset media; never a connected device/controller."""

from __future__ import annotations

import os
import shutil
import sqlite3
import tempfile
import threading
import uuid
from collections.abc import Sequence
from pathlib import Path
from typing import TYPE_CHECKING, Any

from ..core import annotation_projects
from ..sessions.history import HistoryService
from ..sessions.recordings import RecordingService

if TYPE_CHECKING:
    from ..sessions.device import DeviceSession
    from .session import SessionManager

MEDIA_PREFIX = "dataset-media:"


class DatasetMediaSession:
    """Owns private SQLite imports for one load, independently of device lifetime.

    Dataset bundles are **mounted read-only**: no copy is made on load. Editing a
    mounted take (dropFrames) copies it into the session's private temp directory
    first (copy-on-write), so the immutable bundle on disk is never modified.
    """

    def __init__(self) -> None:
        self.media_session_id = MEDIA_PREFIX + str(uuid.uuid4())
        self._recording_lock = threading.RLock()
        # Serialize first writes without blocking readers during the file copy.
        self._materialize_lock = threading.Lock()
        self._recordings_closed = False
        self._recordings_dir: str | None = None
        self._recording_id: str | None = None
        self._recording_db: sqlite3.Connection | None = None
        # recordingId -> 数据集 bundle 内的绝对路径；只读，close 时只清空映射。
        self._readonly_recordings: dict[str, str] = {}
        # hardlink 导入了物理录像的 recordingId；编辑前必须 copy-on-write 断开共享 inode。
        self._shared_recordings: set[str] = set()
        self._recordings = RecordingService(self)

    def close(self) -> None:
        with self._recording_lock:
            self._readonly_recordings.clear()
            self._shared_recordings.clear()
        self._recordings.close()

    def _recording_path(self, recording_id: str) -> str:
        readonly = self._readonly_recordings.get(recording_id)
        if readonly is not None:
            if not os.path.isfile(readonly):
                raise ValueError("找不到这段录屏")
            return readonly
        return self._recordings._recording_path(recording_id)

    def _recording_summary(self, db: sqlite3.Connection, recording_id: str) -> dict[str, Any]:
        return self._recordings._recording_summary(db, recording_id)

    @staticmethod
    def _frame_payload(item: tuple[int, bytes, int, int, float], requested: int) -> dict[str, Any]:
        return HistoryService._frame_payload(item, requested)

    def recording_status(self) -> dict[str, Any]:
        return self._recordings.recording_status()

    def recording_meta(self, recording_id: str, *, after_index: int = -1, limit: int = 100) -> dict[str, Any]:
        return self._recordings.recording_meta(recording_id, after_index=after_index, limit=limit)

    def recording_frame_at(self, recording_id: str, index: int) -> dict[str, Any]:
        return self._recordings.recording_frame_at(recording_id, index)

    def recording_thumb_at(
        self, recording_id: str, index: int, *, edge: int = 160
    ) -> dict[str, Any]:
        return self._recordings.recording_thumb_at(recording_id, index, edge=edge)

    def drop_recording_frames(self, recording_id: str, indices: Sequence[int]) -> dict[str, Any]:
        return self._recordings.drop_frames(recording_id, indices)

    def delete_recording(self, recording_id: str) -> None:
        self._recordings.delete_recording(recording_id)

    def find_recording_duplicates(self, recording_id: str, threshold: float) -> dict[str, Any]:
        from ..sessions.recording_duplicates import find_duplicates

        return find_duplicates(self, recording_id, threshold)

    def open_annotation_project(self, path: str, *, copy: bool = True) -> dict[str, Any]:
        if copy:
            return self._recordings.open_annotation_project(path)
        return self.attach_annotation_bundle(path)

    # ------------------------------------------------------------------ 只读挂载

    def attach_annotation_bundle(self, path: str) -> dict[str, Any]:
        """Mount a validated recording bundle read-only; recording IDs stay identical."""
        return annotation_projects.attach_annotation_project(self, path)

    def attach_readonly_recording(self, recording_id: str, path: Path) -> None:
        """Register one bundle file as a read-only reference (called under bundle lock)."""
        with self._recording_lock:
            if self._recordings_closed:
                raise RuntimeError("会话已关闭，不能挂载标注项目")
            if self._recordings_dir is not None:
                writable = Path(self._recordings_dir) / f"{recording_id}.sqlite3"
                if writable.is_file():
                    return  # 本会话已经 copy-on-write 过这段录像，私有副本优先。
            resolved = Path(path).resolve()
            if not resolved.is_file():
                raise ValueError("录屏文件缺失")
            self._readonly_recordings[recording_id] = str(resolved)

    def detach_readonly_recording(self, recording_id: str) -> bool:
        """Forget a mounted take without touching the bundle file; returns whether it was mounted."""
        with self._recording_lock:
            return self._readonly_recordings.pop(recording_id, None) is not None

    def ensure_writable_recording(self, recording_id: str) -> None:
        """Copy-on-write a mounted / hard-linked take into session private storage."""
        with self._materialize_lock:
            with self._recording_lock:
                if self._recordings_closed:
                    raise RuntimeError("会话已关闭，不能编辑录屏")
                readonly = self._readonly_recordings.get(recording_id)
                shared = recording_id in self._shared_recordings
                if readonly is None and not shared:
                    return
                source = Path(readonly) if readonly is not None else Path(self._recordings._recording_path(recording_id))
                if self._recordings_dir is None:
                    self._recordings_dir = tempfile.mkdtemp(prefix="gamepilot-dataset-media-")
                destination = Path(self._recordings_dir) / f"{recording_id}.sqlite3"
            temporary = destination.with_name(f"{destination.name}.{uuid.uuid4().hex}.tmp")
            try:
                # 在锁外复制：159MB 录像的复制不阻塞 frameAt/缩略图读取。
                shutil.copyfile(source, temporary)
                with self._recording_lock:
                    if self._recordings_closed:
                        raise RuntimeError("会话已关闭，不能编辑录屏")
                    # Deletion or replacement while copying must not resurrect a take.
                    if readonly is not None and self._readonly_recordings.get(recording_id) != readonly:
                        raise ValueError("找不到这段录屏")
                    if shared and (recording_id not in self._shared_recordings or not source.is_file()):
                        raise ValueError("找不到这段录屏")
                    os.replace(temporary, destination)
                    self._readonly_recordings.pop(recording_id, None)
                    self._shared_recordings.discard(recording_id)
            finally:
                temporary.unlink(missing_ok=True)

    def adopt(self, source: DeviceSession, recording_id: str) -> None:
        """Import a finished live take: hard-link first, fall back to a verified copy."""
        with annotation_projects._BUNDLE_LOCK, self._recording_lock, source._recording_lock:
            if self._recordings_closed or source._recordings_closed:
                raise RuntimeError("会话已关闭，不能导入录屏")
            if recording_id == source._recording_id:
                raise RuntimeError("录制中不能导入录屏，请先停止录屏")
            path = Path(source._recording_path(recording_id))
            if self._recordings_dir is None:
                self._recordings_dir = tempfile.mkdtemp(prefix="gamepilot-dataset-media-")
            destination = Path(self._recordings_dir) / f"{recording_id}.sqlite3"
            if destination.exists():
                return
            try:
                os.link(path, destination)
            except OSError:
                try:
                    annotation_projects._backup(path.resolve(), destination)
                except BaseException:
                    destination.unlink(missing_ok=True)
                    raise
            else:
                # 同一个 inode：编辑前必须 COW，否则会改到物理会话正在用的录像。
                self._shared_recordings.add(recording_id)


def resolve_recording_session(
    manager: SessionManager, device_id: str, recording_id: str | None = None,
) -> DeviceSession | DatasetMediaSession:
    """Only explicit media tokens may adopt physical takes; live RPC stays physical."""
    if not device_id.startswith(MEDIA_PREFIX):
        return manager.get(device_id)
    session = manager.get_media_session(device_id)
    if recording_id is None:
        return session
    try:
        session._recording_path(recording_id)
        return session
    except ValueError:
        pass
    for source in list(manager.sessions.values()):
        with source._recording_lock:
            try:
                source._recording_path(recording_id)
            except ValueError:
                continue
            if recording_id == source._recording_id:
                return source
        session.adopt(source, recording_id)
        return session
    raise ValueError("找不到这段录屏")
