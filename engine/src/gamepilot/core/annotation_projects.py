"""Durable annotation bundles; only session-private copies are ever editable.

Immutable snapshot filenames + an atomic manifest commit make repeated saves safe
without renaming/replacing an existing user directory or deleting unrelated files.
"""

from __future__ import annotations

import contextlib
import json
import os
import re
import sqlite3
import tempfile
import threading
import time
import uuid
from pathlib import Path
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    from .recording_owner import RecordingOwner

MAX_PROJECT_BYTES = 256 * 1024 * 1024
MAX_MANIFEST_BYTES = MAX_PROJECT_BYTES + 4 * 1024 * 1024
_BUNDLE_LOCK = threading.RLock()
# One budget covers copying and all validation, including SQLite BUSY/LOCKED retries.
_SNAPSHOT_TIMEOUT_SECONDS = 60.0
_BACKUP_PAGES = 128
_BACKUP_RETRY_SLEEP_SECONDS = 0.05
_VALIDATION_PROGRESS_STEPS = 1000
_ID = re.compile(r"[0-9a-f]{32}\Z")
_FILENAME = re.compile(r"[a-zA-Z0-9_-]+\.sqlite3\Z")


def _check_deadline(deadline: float) -> None:
    if time.monotonic() >= deadline:
        raise ValueError("录屏快照复制或校验超时，请稍后重试")


def _project_json(project: Any) -> bytes:
    if not isinstance(project, dict):
        raise ValueError("project 必须是 JSON 对象")
    try:
        encoded = json.dumps(project, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode("utf-8")
    except (TypeError, ValueError, UnicodeError, RecursionError) as exc:
        raise ValueError("project 必须是有效 JSON 对象") from exc
    if len(encoded) > MAX_PROJECT_BYTES:
        raise ValueError("project JSON 超过 256 MiB 上限")
    return encoded


def _directory(path: str) -> Path:
    if not isinstance(path, str) or not path.strip() or "\x00" in path:
        raise ValueError("path 必须是非空绝对目录路径")
    target = Path(path)
    if not target.is_absolute() or target.is_symlink():
        raise ValueError("path 必须是绝对目录路径，不能是符号链接")
    target = target.resolve()
    if target.exists() and not target.is_dir():
        raise ValueError("path 必须是目录")
    return target


def _no_duplicates(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    result: dict[str, Any] = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("manifest 含重复 JSON 键")
        result[key] = value
    return result


def _read_manifest(target: Path) -> dict[str, Any]:
    manifest = target / "manifest.json"
    if manifest.is_symlink() or not manifest.is_file():
        raise ValueError("找不到 annotation project manifest.json")
    try:
        # 不要用 read(MAX_MANIFEST_BYTES + 1)：BufferedReader 会按请求大小预分配
        # 一份 260MB 的缓冲区，正常的 1KB manifest 也要白花 ~50ms。分块读并保持上限。
        chunks: list[bytes] = []
        total = 0
        with manifest.open("rb") as stream:
            while total <= MAX_MANIFEST_BYTES:
                chunk = stream.read(1 << 20)
                if not chunk:
                    break
                chunks.append(chunk)
                total += len(chunk)
        raw = b"".join(chunks)
        if len(raw) > MAX_MANIFEST_BYTES:
            raise ValueError("manifest 超过大小上限")
        data = json.loads(raw, object_pairs_hook=_no_duplicates)
    except (OSError, UnicodeError, json.JSONDecodeError, RecursionError) as exc:
        raise ValueError("无法读取 annotation project manifest") from exc
    if not isinstance(data, dict) or type(data.get("version")) is not int or data["version"] != 1:
        raise ValueError("不支持的 annotation project manifest version")
    _project_json(data.get("project"))
    recordings = data.get("recordings")
    if not isinstance(recordings, dict):
        raise ValueError("manifest recordings 必须是对象")
    seen: set[str] = set()
    for original_id, filename in recordings.items():
        if not isinstance(original_id, str) or not _ID.fullmatch(original_id):
            raise ValueError("manifest 含无效 recordingId")
        if not isinstance(filename, str) or not _FILENAME.fullmatch(filename) or filename.casefold() in seen:
            raise ValueError("manifest 含无效或重复的录屏文件名（禁止路径穿越）")
        seen.add(filename.casefold())
        recording = target / filename
        if recording.is_symlink() or not recording.is_file() or recording.resolve().parent != target:
            raise ValueError("manifest 录屏文件缺失或不在项目目录内")
    return data


def _validate_recording(db: sqlite3.Connection, *, deadline: float | None = None) -> None:
    if deadline is None:
        deadline = time.monotonic() + _SNAPSHOT_TIMEOUT_SECONDS
    _check_deadline(deadline)

    def expired() -> bool:
        return time.monotonic() >= deadline

    db.set_progress_handler(expired, _VALIDATION_PROGRESS_STEPS)
    try:
        if db.execute("PRAGMA quick_check").fetchall() != [("ok",)]:
            raise ValueError("录屏 SQLite 完整性校验失败")
        kind = db.execute("SELECT type FROM sqlite_master WHERE name = 'frames'").fetchone()
        columns = db.execute("PRAGMA table_info(frames)").fetchall()
        expected = [
            ("idx", "INTEGER", 0, 1),
            ("jpeg", "BLOB", 1, 0),
            ("width", "INTEGER", 1, 0),
            ("height", "INTEGER", 1, 0),
            ("ts", "REAL", 1, 0),
        ]
        if kind != ("table",) or [(row[1], row[2].upper(), row[3], row[5]) for row in columns] != expected:
            raise ValueError("录屏 SQLite frames schema 无效")
        invalid = db.execute(
            "SELECT 1 FROM frames WHERE typeof(idx) != 'integer' OR typeof(jpeg) != 'blob' OR length(jpeg) = 0 "
            "OR typeof(width) != 'integer' OR width <= 0 OR typeof(height) != 'integer' OR height <= 0 "
            "OR typeof(ts) NOT IN ('real', 'integer') LIMIT 1"
        ).fetchone()
        if invalid:
            raise ValueError("录屏 SQLite frames 数据无效")
        _check_deadline(deadline)
    except sqlite3.Error as exc:
        # SQLITE_INTERRUPT is a timeout only when our budget actually expired.
        _check_deadline(deadline)
        raise ValueError("录屏 SQLite 损坏或 frames schema 无效") from exc
    finally:
        db.set_progress_handler(None, 0)


def _backup(source: Path, destination: Path) -> None:
    deadline = time.monotonic() + _SNAPSHOT_TIMEOUT_SECONDS
    _check_deadline(deadline)

    def progress(_status: int, _remaining: int, _total: int) -> None:
        _check_deadline(deadline)

    try:
        with (
            contextlib.closing(sqlite3.connect(source.as_uri() + "?mode=ro", uri=True, timeout=0)) as src,
            contextlib.closing(sqlite3.connect(destination, timeout=0)) as dst,
        ):
            # backup() otherwise retries BUSY/LOCKED forever, even with connect(timeout=0).
            src.backup(
                dst,
                pages=_BACKUP_PAGES,
                progress=progress,
                sleep=min(_BACKUP_RETRY_SLEEP_SECONDS, _SNAPSHOT_TIMEOUT_SECONDS),
            )
            _check_deadline(deadline)
            _validate_recording(dst, deadline=deadline)
            _check_deadline(deadline)
    except sqlite3.Error as exc:
        _check_deadline(deadline)
        raise ValueError("录屏 SQLite 损坏，不能复制") from exc
    # SQLite commit has synchronized its contents; also flush the closed snapshot.
    with destination.open("r+b") as stream:
        os.fsync(stream.fileno())
    # Never let the caller publish a snapshot that exhausted its budget during flush.
    _check_deadline(deadline)


def save_annotation_project(
    session: RecordingOwner, path: str, recording_ids: list[str], project: dict[str, Any]
) -> dict[str, Any]:
    project_bytes = _project_json(project)
    if not isinstance(recording_ids, list) or any(not isinstance(item, str) for item in recording_ids):
        raise ValueError("recordingIds 必须是字符串数组")
    target = _directory(path)
    # 自动保存使用应用数据目录里的固定路径：父目录可能还不存在，按需创建（只建目录，不删内容）。
    target.parent.mkdir(parents=True, exist_ok=True)
    with _BUNDLE_LOCK, session._recording_lock:
        if session._recordings_closed:
            raise RuntimeError("会话已关闭，不能保存标注项目")
        if session._recordings_dir is not None and target.is_relative_to(Path(session._recordings_dir).resolve()):
            raise ValueError("项目目录不能位于会话录屏临时目录中")
        sources = {}
        for recording_id in dict.fromkeys(recording_ids):
            if recording_id == session._recording_id:
                raise RuntimeError("录制中不能保存标注项目，请先停止录屏")
            sources[recording_id] = Path(session._recording_path(recording_id))
        if target.exists() and any(target.iterdir()):
            _read_manifest(target)  # Valid v1 manifest is the ownership marker; never replace an unrelated directory.
        with tempfile.TemporaryDirectory(prefix=".gamepilot-project-", dir=target.parent) as staging:
            stage = Path(staging)
            recordings = {}
            for recording_id, source in sources.items():
                filename = f"recording-{uuid.uuid4().hex}.sqlite3"
                _backup(source, stage / filename)
                recordings[recording_id] = filename
            manifest = (
                b'{"version":1,"project":' + project_bytes + b',"recordings":' + json.dumps(recordings).encode() + b"}"
            )
            if len(manifest) > MAX_MANIFEST_BYTES:
                raise ValueError("manifest 超过大小上限")
            with (stage / "manifest.json").open("wb") as stream:
                stream.write(manifest)
                stream.flush()
                os.fsync(stream.fileno())
            if not target.exists():
                # rename is atomic and does not replace a nonempty destination.
                stage.rename(target)
            else:
                published: list[Path] = []
                try:
                    for filename in recordings.values():
                        destination = target / filename
                        (stage / filename).rename(destination)
                        published.append(destination)
                    os.replace(stage / "manifest.json", target / "manifest.json")
                except BaseException:
                    for destination in published:
                        destination.unlink(missing_ok=True)  # Only this attempt's unique generated files.
                    raise
    return {"path": str(target)}


def open_annotation_project(session: RecordingOwner, path: str) -> dict[str, Any]:
    target = _directory(path)
    with _BUNDLE_LOCK, session._recording_lock:
        if session._recordings_closed:
            raise RuntimeError("会话已关闭，不能打开标注项目")
        manifest = _read_manifest(target)
        # A private import staging directory prevents partial imports on corrupt bundles.
        with tempfile.TemporaryDirectory(prefix="gamepilot-project-import-") as staging:
            stage = Path(staging)
            recording_ids = {}
            for original_id, filename in manifest["recordings"].items():
                new_id = uuid.uuid4().hex
                _backup(target / filename, stage / f"{new_id}.sqlite3")
                recording_ids[original_id] = new_id
            if recording_ids and session._recordings_dir is None:
                session._recordings_dir = tempfile.mkdtemp(prefix="gamepilot-recordings-")
            published: list[Path] = []
            try:
                for new_id in recording_ids.values():
                    assert session._recordings_dir is not None
                    destination = Path(session._recordings_dir) / f"{new_id}.sqlite3"
                    (stage / f"{new_id}.sqlite3").rename(destination)
                    published.append(destination)
            except BaseException:
                for destination in published:
                    destination.unlink(missing_ok=True)
                raise
        return {"project": manifest["project"], "recordingIds": recording_ids}


def attach_annotation_project(session: Any, path: str) -> dict[str, Any]:
    """Validate a bundle and mount its recordings read-only (no SQLite copies).

    The dataset-media session keeps ``recordingId -> 绝对路径`` references; the ids
    stay identical on purpose so callers (and the frontend) never have to remap them.
    """
    target = _directory(path)
    attach = getattr(session, "attach_readonly_recording", None)
    if attach is None:
        raise TypeError("会话不支持只读录像挂载")
    with _BUNDLE_LOCK, session._recording_lock:
        if session._recordings_closed:
            raise RuntimeError("会话已关闭，不能打开标注项目")
        manifest = _read_manifest(target)
        recording_ids = {}
        recording_files = {}
        for original_id, filename in manifest["recordings"].items():
            attach(original_id, target / filename)
            recording_ids[original_id] = original_id
            recording_files[original_id] = str(target / filename)
        return {
            "project": manifest["project"],
            "recordingIds": recording_ids,
            "recordingFiles": recording_files,
        }
