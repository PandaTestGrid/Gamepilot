"""Recording metadata and immutable bundles owned by named training datasets."""

from __future__ import annotations

import json
import math
import os
import re
import shutil
import tempfile
import time
import uuid
import weakref
from dataclasses import dataclass
from pathlib import Path
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    from collections.abc import Iterable

    from ..recording_owner import RecordingOwner

MISSING = object()
_BUNDLE = re.compile(r"recordings/[0-9a-f]{32}\Z")
_Signature = tuple[int, int, int]
#: Read-only bundle GC grace period: a bundle written this recently is never removed.
_GC_GRACE_SECONDS = 30.0


@dataclass(frozen=True)
class _Snapshot:
    source: Path
    signature: _Signature
    published: Path
    published_signature: _Signature


@dataclass(frozen=True)
class _SavedBundle:
    relative: str
    manifest_signature: _Signature
    recordings: dict[str, _Snapshot]


# Session identity is part of the ownership boundary; never seed this from disk
# metadata or retain a session (and its temporary recordings) after it is closed.
_CACHE: weakref.WeakKeyDictionary[RecordingOwner, dict[Path, _SavedBundle]] = weakref.WeakKeyDictionary()


def _signature(path: Path) -> _Signature:
    stat = path.stat()
    return stat.st_size, stat.st_mtime_ns, stat.st_ctime_ns


def _reusable(snapshot: _Snapshot, source: Path, signature: _Signature) -> bool:
    try:
        return (
            snapshot.source == source
            and snapshot.signature == signature
            and not snapshot.published.is_symlink()
            and _signature(snapshot.published) == snapshot.published_signature
        )
    except OSError:
        return False


def _save_bundle(directory: Path, recordings: list[dict[str, Any]], session: RecordingOwner) -> str:
    from .. import annotation_projects as projects

    project_bytes = projects._project_json({"recordings": recordings})
    directory = directory.resolve()
    with projects._BUNDLE_LOCK, session._recording_lock:
        if session._recordings_closed:
            raise RuntimeError("会话已关闭，不能保存标注项目")
        if session._recordings_dir is not None and directory.is_relative_to(Path(session._recordings_dir).resolve()):
            raise ValueError("项目目录不能位于会话录屏临时目录中")
        session_dir = Path(session._recordings_dir).resolve() if session._recordings_dir is not None else None
        readonly = getattr(session, "_readonly_recordings", None)
        readonly = readonly if isinstance(readonly, dict) else {}
        sources: dict[str, tuple[Path, _Signature, bool, bool]] = {}
        for recording_id in dict.fromkeys(item["recordingId"] for item in recordings):
            if recording_id == session._recording_id:
                raise RuntimeError("录制中不能保存标注项目，请先停止录屏")
            path = Path(session._recording_path(recording_id))
            source = path.resolve()
            mounted = readonly.get(recording_id)
            is_readonly = isinstance(mounted, str) and Path(mounted).resolve() == source
            in_session = session_dir is not None and source.parent == session_dir
            # 只读挂载的 bundle 文件不在会话临时目录里，但同样是本会话拥有的合法源。
            if path.is_symlink() or not (in_session or is_readonly):
                raise ValueError("录屏文件不在会话目录内")
            # A stat of the main DB cannot describe uncheckpointed WAL changes.
            cacheable = not any(Path(str(source) + suffix).exists() for suffix in ("-wal", "-journal"))
            sources[recording_id] = (source, _signature(source), cacheable, is_readonly)

        cache = _CACHE.setdefault(session, {})
        previous = cache.get(directory)
        reusable = {
            recording_id: previous.recordings[recording_id]
            for recording_id, (source, signature, cacheable, _mounted) in sources.items()
            if previous is not None and cacheable and recording_id in previous.recordings
            and _reusable(previous.recordings[recording_id], source, signature)
        }
        if previous is not None and reusable.keys() == sources.keys() == previous.recordings.keys():
            manifest = directory / previous.relative / "manifest.json"
            try:
                if not manifest.is_symlink() and _signature(manifest) == previous.manifest_signature:
                    # Dataset metadata is authoritative; restore only uses this
                    # bundle's recordings map, not its stale project metadata.
                    return previous.relative
            except OSError:
                pass

        relative = f"recordings/{uuid.uuid4().hex}"
        target = directory / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(prefix=".gamepilot-project-", dir=target.parent) as staging:
            stage = Path(staging)
            filenames = {}
            for recording_id, (source, _, _, is_readonly) in sources.items():
                filename = f"recording-{uuid.uuid4().hex}.sqlite3"
                destination = stage / filename
                if recording_id in reusable:
                    try:
                        os.link(reusable[recording_id].published, destination)
                    except OSError:
                        shutil.copyfile(reusable[recording_id].published, destination)
                        with destination.open("r+b") as stream:
                            os.fsync(stream.fileno())
                elif is_readonly:
                    # 不可变 bundle 只读复用：优先硬链接同一个 inode，不整包复制。
                    try:
                        os.link(source, destination)
                    except OSError:
                        projects._backup(source, destination)
                else:
                    projects._backup(source, destination)
                filenames[recording_id] = filename
            manifest_bytes = (
                b'{"version":1,"project":' + project_bytes
                + b',"recordings":' + json.dumps(filenames).encode() + b"}"
            )
            if len(manifest_bytes) > projects.MAX_MANIFEST_BYTES:
                raise ValueError("manifest 超过大小上限")
            with (stage / "manifest.json").open("wb") as stream:
                stream.write(manifest_bytes)
                stream.flush()
                os.fsync(stream.fileno())
            stage.rename(target)  # Publish a complete, unique immutable bundle.

        # Only successful publication may seed reuse. Recheck source signatures
        # so an unexpected external writer cannot associate stale bytes with a
        # newer source; normal session edits are excluded by the recording lock.
        snapshots = {
            recording_id: _Snapshot(source, signature, target / filenames[recording_id],
                                    _signature(target / filenames[recording_id]))
            for recording_id, (source, signature, cacheable, _mounted) in sources.items()
            if cacheable and _signature(source) == signature
        }
        cache[directory] = _SavedBundle(relative, _signature(target / "manifest.json"), snapshots)
        return relative


def parse(raw: object) -> list[dict[str, Any]]:
    if not isinstance(raw, list):
        raise ValueError("recordings 必须是数组")
    result = []
    seen = set()
    for item in raw:
        if not isinstance(item, dict) or not {"id", "recordingId", "label", "indices", "createdAt"} <= item.keys():
            raise ValueError("recordings 含无效录像元数据")
        if set(item) - {"id", "recordingId", "label", "indices", "createdAt", "fps"}:
            raise ValueError("recordings 含未知字段")
        if any(not isinstance(item[key], str) or not item[key].strip() for key in ("id", "recordingId")):
            raise ValueError("recordings id/recordingId 必须是非空字符串")
        if not re.fullmatch(r"[0-9a-f]{32}", item["recordingId"]):
            raise ValueError("recordings recordingId 无效")
        if item["id"] in seen or not isinstance(item["label"], str):
            raise ValueError("recordings id 重复或 label 无效")
        seen.add(item["id"])
        indices = item["indices"]
        if not isinstance(indices, list) or any(type(index) is not int or index < 0 for index in indices):
            raise ValueError("recordings indices 必须是非负整数数组")
        for key in ("createdAt", "fps"):
            if key not in item:
                continue
            value = item[key]
            if type(value) not in (int, float) or not math.isfinite(value) or (key == "fps" and value <= 0):
                raise ValueError(f"recordings {key} 无效")
        result.append({**item, "indices": list(indices)})
    return result


def save(directory: Path, document: dict[str, Any], raw: object, session: RecordingOwner | None) -> None:
    if raw is MISSING:
        return
    recordings = parse(raw)
    if not recordings:
        document.pop("recordingBundle", None)
        document.pop("recordings", None)
        return
    if session is None:
        raise ValueError("保存录像需要 deviceId")
    relative = _save_bundle(directory, recordings, session)
    document["recordingBundle"] = relative
    document["recordings"] = recordings


def restore(
    directory: Path, document: dict[str, Any], session: RecordingOwner | None
) -> tuple[list[dict[str, Any]] | None, dict[str, str]]:
    relative = document.get("recordingBundle")
    if relative is None:
        return None, {}
    if not isinstance(relative, str) or not _BUNDLE.fullmatch(relative):
        raise ValueError("训练数据集录像路径无效")
    recordings = parse(document.get("recordings"))
    if session is None:
        raise ValueError("打开录像需要 deviceId")
    target = directory / relative
    if target.is_symlink() or target.resolve().parent != directory.resolve() / "recordings":
        raise ValueError("训练数据集录像路径无效")
    attach = getattr(session, "attach_annotation_bundle", None)
    if attach is not None:
        # 标准资产管线：只校验 + 只读挂载，不复制 SQLite；recordingId 保持原样。
        opened = attach(str(target.resolve()))
    else:
        # 兼容旧会话（DeviceSession）：仍按原行为导入私有副本并分配新 ID。
        opened = session.open_annotation_project(str(target.resolve()))
    mapping = opened["recordingIds"]
    if any(item["recordingId"] not in mapping for item in recordings):
        raise ValueError("训练数据集录像资源缺失")
    _seed_mounted_cache(session, directory, target, mapping, opened.get("recordingFiles"))
    return [{**item, "recordingId": mapping[item["recordingId"]]} for item in recordings], mapping


def _seed_mounted_cache(
    session: Any,
    directory: Path,
    bundle: Path,
    mapping: dict[str, str],
    recording_files: dict[str, str] | None = None,
) -> None:
    """Remember a mounted bundle so an unchanged save reuses it instead of copying.

    The cached stat signatures are re-checked by ``_save_bundle``; any COW edit
    changes the source file and naturally falls back to writing a new bundle.
    """
    if not mapping:
        return
    if recording_files is None:
        from .. import annotation_projects as projects

        try:
            recording_files = {
                original_id: str(bundle / filename)
                for original_id, filename in projects._read_manifest(bundle)["recordings"].items()
            }
        except (OSError, ValueError):
            return
    try:
        snapshots: dict[str, _Snapshot] = {}
        for original_id, mounted_id in mapping.items():
            filename = recording_files[original_id]
            source = Path(session._recording_path(mounted_id)).resolve()
            published = Path(filename).resolve()
            snapshots[mounted_id] = _Snapshot(source, _signature(source), published, _signature(published))
        manifest_signature = _signature(bundle / "manifest.json")
    except (OSError, ValueError, KeyError):
        return
    _CACHE.setdefault(session, {})[directory.resolve()] = _SavedBundle(
        f"recordings/{bundle.name}",
        manifest_signature,
        snapshots,
    )


def collect_unreferenced_bundles(
    directory: Path,
    *,
    keep: str | None,
    media_sessions: Iterable[Any],
    grace_seconds: float | None = None,
) -> list[str]:
    """Delete old bundle dirs that neither the current manifest nor a live session references.

    Safety first: only direct ``recordings/<32 hex>`` children are candidates, the
    current manifest bundle and any bundle mounted by an active media session are
    always kept, and freshly written bundles are protected by a grace period.
    """
    if grace_seconds is None:
        grace_seconds = _GC_GRACE_SECONDS
    root = directory / "recordings"
    if root.is_symlink() or not root.is_dir():
        return []
    root_resolved = root.resolve()
    referenced: set[str] = set()
    if isinstance(keep, str) and _BUNDLE.fullmatch(keep):
        referenced.add(keep)
    for session in list(media_sessions):
        readonly = getattr(session, "_readonly_recordings", None)
        if not isinstance(readonly, dict):
            continue
        for value in list(readonly.values()):
            try:
                parent = Path(value).resolve().parent
            except OSError:
                continue
            if parent.parent != root_resolved:
                continue
            relative = f"recordings/{parent.name}"
            if _BUNDLE.fullmatch(relative):
                referenced.add(relative)
    cutoff = time.time() - grace_seconds
    removed: list[str] = []
    for child in sorted(root.iterdir()):
        if child.is_symlink() or not child.is_dir():
            continue
        relative = f"recordings/{child.name}"
        if not _BUNDLE.fullmatch(relative) or relative in referenced:
            continue
        try:
            if child.stat().st_mtime > cutoff:
                continue  # Just-written bundle: never guess, keep it.
            shutil.rmtree(child)
        except OSError:
            continue
        removed.append(relative)
    return removed
