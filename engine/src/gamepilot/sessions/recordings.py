"""RecordingService: extracted session responsibility; shared state belongs to DeviceSession."""

from __future__ import annotations

import base64
import contextlib
import logging
import os
import shutil
import sqlite3
import tempfile
import threading
import uuid
from collections.abc import Sequence
from pathlib import Path
from typing import TYPE_CHECKING, Any

from ..config import config_dir
from ..core.frame import Frame

if TYPE_CHECKING:
    from .device import DeviceSession


logger = logging.getLogger("gamepilot.session")

#: 一次删除的帧号上限，也是返回「剩余帧号」的上限（更大的录制继续用 meta 分页读）。
MAX_DROP_FRAMES = 100_000
#: SQLite 老版本的绑定参数上限是 999，按块删避免 "too many SQL variables"。
_DROP_CHUNK = 500

#: 时间轴缩略图：长边像素、JPEG 质量、磁盘缓存上限（超出按 mtime 淘汰）。
THUMB_EDGE_DEFAULT = 160
THUMB_EDGE_MIN = 32
THUMB_EDGE_MAX = 512
THUMB_QUALITY = 75
THUMB_CACHE_LIMIT_BYTES = 64 * 1024 * 1024
#: 每生成这么多张才检查一次容量，避免每取一张图都扫缓存目录。
_THUMB_PRUNE_EVERY = 32
_thumb_generation_lock = threading.Lock()
_thumb_generation_count = 0


def _is_readonly(session: Any, recording_id: str) -> bool:
    """Dataset media sessions mount immutable bundles instead of copying them."""
    readonly = getattr(session, "_readonly_recordings", None)
    return bool(readonly and recording_id in readonly)


def _open_recording_db(session: Any, path: str, recording_id: str) -> sqlite3.Connection:
    # 只读挂载的 bundle 永远用 mode=ro 打开：既不创建 journal，也不改 mtime。
    if _is_readonly(session, recording_id):
        return sqlite3.connect(Path(path).as_uri() + "?mode=ro", uri=True)
    return sqlite3.connect(path)


def _thumb_root() -> Path:
    return Path(config_dir()) / "recording-thumbs"


def _thumb_path(recording_id: str, edge: int, index: int) -> Path:
    return _thumb_root() / recording_id / str(edge) / f"{index}.jpg"


def _thumb_dims(image: Any) -> tuple[int, int]:
    height, width = image.shape[:2]
    return int(width), int(height)


def _read_thumb_cache(path: Path) -> tuple[str, int, int] | None:
    try:
        data = path.read_bytes()
    except OSError:
        return None
    if not data:
        return None
    import cv2
    import numpy as np

    image = cv2.imdecode(np.frombuffer(data, np.uint8), cv2.IMREAD_COLOR)
    if image is None:
        with contextlib.suppress(OSError):
            path.unlink()
        return None
    width, height = _thumb_dims(image)
    return base64.b64encode(data).decode("ascii"), width, height


def _render_thumb(jpeg: bytes, edge: int) -> tuple[bytes, int, int]:
    """Decode the full JPEG, downscale the long edge, re-encode as a small JPEG."""
    import cv2
    import numpy as np

    image = cv2.imdecode(np.frombuffer(jpeg, np.uint8), cv2.IMREAD_COLOR)
    if image is None:
        raise ValueError("录屏帧不是可解码的图像")
    height, width = image.shape[:2]
    longest = max(height, width)
    if longest > edge:
        scale = edge / float(longest)
        size = (max(1, round(width * scale)), max(1, round(height * scale)))
        image = cv2.resize(image, size, interpolation=cv2.INTER_AREA)
    ok, buffer = cv2.imencode(".jpg", image, [int(cv2.IMWRITE_JPEG_QUALITY), THUMB_QUALITY])
    if not ok:
        raise ValueError("缩略图编码失败")
    thumb_width, thumb_height = _thumb_dims(image)
    return buffer.tobytes(), thumb_width, thumb_height


def _store_thumb(path: Path, jpeg: bytes) -> None:
    temporary = path.with_name(f"{path.name}.{uuid.uuid4().hex}.tmp")
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        temporary.write_bytes(jpeg)
        os.replace(temporary, path)
    except OSError:
        with contextlib.suppress(OSError):
            temporary.unlink()
        logger.debug("缩略图缓存写入失败: %s", path, exc_info=True)


def _prune_thumbs() -> None:
    """Keep the on-disk thumbnail cache bounded; oldest files go first."""
    try:
        root = _thumb_root()
        files: list[tuple[float, int, Path]] = []
        total = 0
        for path in root.glob("*/*/*.jpg"):
            try:
                stat = path.stat()
            except OSError:
                continue
            files.append((stat.st_mtime, stat.st_size, path))
            total += stat.st_size
        if total <= THUMB_CACHE_LIMIT_BYTES:
            return
        files.sort(key=lambda item: item[0])
        for _mtime, size, path in files:
            if total <= THUMB_CACHE_LIMIT_BYTES:
                break
            with contextlib.suppress(OSError):
                path.unlink()
                total -= size
    except OSError:
        logger.debug("缩略图缓存清理失败", exc_info=True)


def _maybe_prune_thumbs() -> None:
    global _thumb_generation_count

    with _thumb_generation_lock:
        _thumb_generation_count += 1
        should_prune = _thumb_generation_count % _THUMB_PRUNE_EVERY == 0
    if should_prune:
        _prune_thumbs()


def _delete_thumbnails(recording_id: str, indices: Sequence[int] | None = None) -> None:
    root = _thumb_root() / recording_id
    if indices is None:
        shutil.rmtree(root, ignore_errors=True)
        return
    if not root.is_dir():
        return
    for edge_dir in root.iterdir():
        for index in indices:
            with contextlib.suppress(OSError):
                (edge_dir / f"{index}.jpg").unlink()


def _vacuum(path: str) -> None:
    """Reclaim freelist pages left by deleted frames; never fail the caller."""
    try:
        with contextlib.closing(sqlite3.connect(path)) as db:
            db.execute("VACUUM")
    except sqlite3.Error:
        logger.exception("录屏 VACUUM 失败（数据仍可正常读取）: %s", path)


def _vacuum_connection(db: sqlite3.Connection, path: str) -> None:
    try:
        db.execute("VACUUM")
    except sqlite3.Error:
        logger.exception("录屏 VACUUM 失败（数据仍可正常读取）: %s", path)


def _materialize_for_edit(session: Any, recording_id: str) -> None:
    """Copy a read-only / hard-linked take into private writable storage before edits."""
    ensure = getattr(session, "ensure_writable_recording", None)
    if ensure is None:
        return
    shared = getattr(session, "_shared_recordings", None)
    if _is_readonly(session, recording_id) or (shared and recording_id in shared):
        ensure(recording_id)


class RecordingService:
    def __init__(self, session: DeviceSession) -> None:
        self.session = session
        self._sample_every = 1
        self._received = 0

    def close(self) -> None:
        """Close SQLite and remove temporary recordings after worker shutdown."""
        with self.session._recording_lock:
            self.session._recordings_closed = True
            if self.session._recording_db is not None:
                self.session._recording_db.close()
                self.session._recording_db = None
                self.session._recording_id = None
            if self.session._recordings_dir is not None:
                # 临时录制文件和缩略图缓存一起回收；只读 bundle 文件不在这个目录里。
                with contextlib.suppress(OSError):
                    for name in os.listdir(self.session._recordings_dir):
                        if name.endswith(".sqlite3"):
                            _delete_thumbnails(name[: -len(".sqlite3")])
                shutil.rmtree(self.session._recordings_dir, ignore_errors=True)
                self.session._recordings_dir = None

    def _recording_loop(self) -> None:
        while not self.session._stop.is_set():
            with self.session._record_ready:
                self.session._record_ready.wait_for(
                    lambda: self.session._stop.is_set() or self.session._record_pending is not None
                )
                if self.session._stop.is_set():
                    return
                job, self.session._record_pending = self.session._record_pending, None
            if job is not None:
                frame, recording_id = job
                try:
                    self._record_frame(frame, recording_id=recording_id, sampled=True)
                except Exception:
                    logger.exception("录屏写入失败（投屏继续）: %s", self.session.device_id)

    def start_recording(self, sample_every: int = 1) -> dict[str, Any]:
        """Create a disk recording; sample received captures before JPEG encoding."""
        if isinstance(sample_every, bool) or not isinstance(sample_every, int) or not 1 <= sample_every <= 300:
            raise ValueError("sampleEvery 必须是 1 到 300 之间的整数")
        with self.session._recording_lock:
            if self.session._recordings_closed:
                raise RuntimeError("会话已关闭，不能开始录屏")
            if self.session._recording_id is not None:
                raise RuntimeError("已有正在进行的录屏，请先停止")
            if self.session._recordings_dir is None:
                self.session._recordings_dir = tempfile.mkdtemp(prefix="gamepilot-recordings-")
            recording_id = uuid.uuid4().hex
            path = os.path.join(self.session._recordings_dir, f"{recording_id}.sqlite3")
            db = sqlite3.connect(path, check_same_thread=False)
            try:
                db.execute(
                    "CREATE TABLE frames (idx INTEGER PRIMARY KEY, jpeg BLOB NOT NULL, "
                    "width INTEGER NOT NULL, height INTEGER NOT NULL, ts REAL NOT NULL)"
                )
                db.commit()
            except BaseException:
                db.close()
                with contextlib.suppress(OSError):
                    os.remove(path)
                raise
            self._sample_every = sample_every
            self._received = 0
            self.session._recording_id = recording_id
            self.session._recording_db = db
            return {"recordingId": recording_id, "active": True, "count": 0, "firstIndex": 0, "lastIndex": 0}

    def _recording_path(self, recording_id: str) -> str:
        # UUID hex is the only permissible filename, even if supplied by an untrusted RPC caller.
        if len(recording_id) != 32 or any(char not in "0123456789abcdef" for char in recording_id):
            raise ValueError("无效的 recordingId")
        if self.session._recordings_dir is None:
            raise ValueError("找不到这段录屏")
        path = os.path.join(self.session._recordings_dir, f"{recording_id}.sqlite3")
        if not os.path.isfile(path):
            raise ValueError("找不到这段录屏")
        return path

    def recording_thumb_at(
        self, recording_id: str, index: int, *, edge: int = THUMB_EDGE_DEFAULT
    ) -> dict[str, Any]:
        """Cached timeline thumbnail; image decode/scale/encode/write happen outside the lock."""
        if isinstance(index, bool) or not isinstance(index, int) or index < 0:
            raise ValueError("index 必须是帧号")
        if isinstance(edge, bool) or not isinstance(edge, int) or not THUMB_EDGE_MIN <= edge <= THUMB_EDGE_MAX:
            raise ValueError(f"edge 必须在 {THUMB_EDGE_MIN} 到 {THUMB_EDGE_MAX} 之间")
        cache = _thumb_path(recording_id, edge, index)
        cached = _read_thumb_cache(cache)
        if cached is not None:
            data, width, height = cached
            return {"requestedIndex": index, "index": index, "jpeg": data, "width": width, "height": height}
        with self.session._recording_lock:
            path = self.session._recording_path(recording_id)
            with (
                contextlib.nullcontext(self.session._recording_db)
                if recording_id == self.session._recording_id
                else contextlib.closing(_open_recording_db(self.session, path, recording_id))
            ) as db:
                assert db is not None
                row = db.execute("SELECT idx, jpeg FROM frames WHERE idx = ?", (index,)).fetchone()
        if row is None:
            raise ValueError(f"录屏中不存在第 {index} 帧")
        thumbnail, width, height = _render_thumb(row[1], edge)
        _store_thumb(cache, thumbnail)
        _maybe_prune_thumbs()
        return {
            "requestedIndex": index,
            "index": int(row[0]),
            "jpeg": base64.b64encode(thumbnail).decode("ascii"),
            "width": width,
            "height": height,
        }

    def select_frame(self, recording_id: str) -> bool:
        """Count every incoming capture, not its potentially discontinuous frame index."""
        with self.session._recording_lock:
            if self.session._recordings_closed or recording_id != self.session._recording_id:
                return False
            selected = self._received % self._sample_every == 0
            self._received += 1
            return selected

    def _record_frame(self, frame: Frame, *, recording_id: str | None = None, sampled: bool = False) -> None:
        with self.session._recording_lock:
            if recording_id is not None and recording_id != self.session._recording_id:
                return
            recording_id = self.session._recording_id
            if recording_id is None or self.session._recordings_closed:
                return
        if not sampled and not self.select_frame(recording_id):
            return
        # JPEG compression is expensive; do it outside the state lock, then recheck
        # whether stop/delete/close raced with this capture before committing.
        jpeg = self.session._encode_jpeg(frame.image)
        if not jpeg:
            return
        with self.session._recording_lock:
            db = self.session._recording_db
            if db is None or self.session._recordings_closed or self.session._recording_id != recording_id:
                return
            try:
                db.execute(
                    "INSERT INTO frames VALUES (?, ?, ?, ?, ?)",
                    (frame.index, jpeg, int(frame.size[0]), int(frame.size[1]), frame.ts),
                )
                db.commit()
            except sqlite3.Error:
                logger.exception("录屏写盘失败，停止录屏（设备 %s）", self.session.device_id)
                db.close()
                self.session._recording_db = None
                self.session._recording_id = None

    def _recording_summary(self, db: sqlite3.Connection, recording_id: str) -> dict[str, Any]:
        count, first, last = db.execute("SELECT count(*), min(idx), max(idx) FROM frames").fetchone()
        return {
            "recordingId": recording_id,
            "active": recording_id == self.session._recording_id,
            "count": count,
            "firstIndex": first or 0,
            "lastIndex": last or 0,
        }

    def recording_status(self) -> dict[str, Any]:
        """Discover the active recording without changing its writer or sampling state."""
        with self.session._recording_lock:
            recording_id = self.session._recording_id
            if recording_id is None:
                return {"active": False}
            assert self.session._recording_db is not None
            result = self._recording_summary(self.session._recording_db, recording_id)
            result["sampleEvery"] = self._sample_every
            return result

    def stop_recording(self, recording_id: str | None = None) -> dict[str, Any]:
        with self.session._recording_lock:
            if self.session._recording_id is None or (
                recording_id is not None and recording_id != self.session._recording_id
            ):
                raise ValueError("找不到正在进行的录屏")
            assert self.session._recording_db is not None
            path = self.session._recording_path(self.session._recording_id)
            result = self.session._recording_summary(self.session._recording_db, self.session._recording_id)
            self.session._recording_db.close()
            self.session._recording_db = None
            self.session._recording_id = None
            # 删帧留下的 freelist 页在这里收回（159MB → 15MB 量级）；失败不影响停止。
            _vacuum(path)
            result["active"] = False
            return result

    def recording_meta(self, recording_id: str, *, after_index: int = -1, limit: int = 100) -> dict[str, Any]:
        """Page exact frame indices without loading an entire recording into memory."""
        if not 1 <= limit <= 500:
            raise ValueError("limit 必须在 1 到 500 之间")
        with self.session._recording_lock:
            path = self.session._recording_path(recording_id)
            # A live writer shares its connection; finished recordings open read-only.
            with (
                contextlib.nullcontext(self.session._recording_db)
                if recording_id == self.session._recording_id
                else contextlib.closing(_open_recording_db(self.session, path, recording_id))
            ) as db:
                assert db is not None
                result = self.session._recording_summary(db, recording_id)
                indices = [
                    row[0]
                    for row in db.execute(
                        "SELECT idx FROM frames WHERE idx > ? ORDER BY idx LIMIT ?", (after_index, limit + 1)
                    )
                ]
            result["indices"] = indices[:limit]
            result["hasMore"] = len(indices) > limit
            result["nextAfterIndex"] = result["indices"][-1] if result["indices"] else after_index
            return result

    def recording_frame_at(self, recording_id: str, index: int) -> dict[str, Any]:
        """Fetch exactly one recorded index; gaps are errors, never nearest-frame fallback."""
        with self.session._recording_lock:
            path = self.session._recording_path(recording_id)
            with (
                contextlib.nullcontext(self.session._recording_db)
                if recording_id == self.session._recording_id
                else contextlib.closing(_open_recording_db(self.session, path, recording_id))
            ) as db:
                assert db is not None
                row = db.execute("SELECT idx, jpeg, width, height, ts FROM frames WHERE idx = ?", (index,)).fetchone()
            if row is None:
                raise ValueError(f"录屏中不存在第 {index} 帧")
            return self.session._frame_payload(row, index)

    def drop_frames(self, recording_id: str, indices: Sequence[int]) -> dict[str, Any]:
        """Delete chosen frames from a finished recording; unknown frame numbers are ignored.

        Returns the surviving frame numbers in ascending order so the timeline can replace
        its selection without another `recording.meta` round trip.
        """
        if not isinstance(indices, (list, tuple)):
            raise ValueError("indices 必须是整数帧号数组")
        if not 1 <= len(indices) <= MAX_DROP_FRAMES:
            raise ValueError(f"indices 必须是 1 到 {MAX_DROP_FRAMES} 个帧号")
        unique: set[int] = set()
        for index in indices:
            if isinstance(index, bool) or not isinstance(index, int):
                raise ValueError("indices 必须是整数帧号数组")
            unique.add(index)
        if not unique:
            raise ValueError("indices 不能为空")
        # 只读 bundle / 硬链接导入的录像先 copy-on-write 成会话私有副本，绝不改 bundle 本体。
        _materialize_for_edit(self.session, recording_id)
        with self.session._recording_lock:
            if self.session._recordings_closed:
                raise RuntimeError("会话已关闭，不能删除帧")
            # 录制中的文件由 worker 持有写入连接；删除只针对已结束的录制，避免与 INSERT 竞争。
            if recording_id == self.session._recording_id:
                raise RuntimeError("录制中不能删除帧")
            path = self.session._recording_path(recording_id)
            ordered = sorted(unique)
            with contextlib.closing(sqlite3.connect(path)) as db:
                try:
                    removed = 0
                    for start in range(0, len(ordered), _DROP_CHUNK):
                        chunk = ordered[start : start + _DROP_CHUNK]
                        placeholders = ",".join("?" * len(chunk))
                        removed += db.execute(f"DELETE FROM frames WHERE idx IN ({placeholders})", chunk).rowcount
                    db.commit()
                except sqlite3.Error:
                    db.rollback()
                    raise
                # 帧行删掉后立即 VACUUM 回收空闲页（失败只记日志）。
                _vacuum_connection(db, path)
                count, first, last = db.execute("SELECT count(*), min(idx), max(idx) FROM frames").fetchone()
                remaining = [
                    row[0] for row in db.execute("SELECT idx FROM frames ORDER BY idx LIMIT ?", (MAX_DROP_FRAMES,))
                ]
        _delete_thumbnails(recording_id, ordered)
        return {
            "recordingId": recording_id,
            "removed": removed,
            "count": count,
            "firstIndex": first or 0,
            "lastIndex": last or 0,
            "indices": remaining,
        }

    def save_annotation_project(self, path: str, recording_ids: list[str], project: dict[str, Any]) -> dict[str, Any]:
        from ..core.annotation_projects import save_annotation_project

        return save_annotation_project(self.session, path, recording_ids, project)

    def open_annotation_project(self, path: str) -> dict[str, Any]:
        from ..core.annotation_projects import open_annotation_project

        return open_annotation_project(self.session, path)

    def delete_recording(self, recording_id: str) -> None:
        detach = getattr(self.session, "detach_readonly_recording", None)
        with self.session._recording_lock:
            if detach is not None and detach(recording_id):
                # 只读挂载的 bundle：只解除本会话映射，数据集文件必须原样保留。
                _delete_thumbnails(recording_id)
                return
            path = self.session._recording_path(recording_id)
            if recording_id == self.session._recording_id:
                assert self.session._recording_db is not None
                self.session._recording_db.close()
                self.session._recording_db = None
                self.session._recording_id = None
            os.remove(path)
        _delete_thumbnails(recording_id)
