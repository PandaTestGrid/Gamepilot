"""Durable bundles survive session destruction, never editing the saved SQLite."""

from __future__ import annotations

import contextlib
import inspect
import json
import sqlite3
from io import StringIO
from pathlib import Path
from typing import Any

import numpy as np
import pytest

from gamepilot.core import annotation_projects as bundles
from gamepilot.core.frame import Frame
from gamepilot.devices.synthetic_test import SyntheticController
from gamepilot.project import Project
from gamepilot.rpc.stdio import RpcServer
from gamepilot.session import DeviceSession
from gamepilot.sessions.recordings import RecordingService


@pytest.fixture()
def session(tmp_path: Path):
    controller = SyntheticController()
    controller.connect()
    instance = DeviceSession(
        "synthetic:annotation-project", controller, Project(root=str(tmp_path / "flow")).ensure(), lambda *_: None
    )
    try:
        yield instance
    finally:
        instance.stop()


def record(session: DeviceSession, *, active: bool = False) -> str:
    recording_id = session.start_recording()["recordingId"]
    for index in (2, 7, 11):
        session._record_frame(Frame(image=np.full((12, 16, 3), index, dtype=np.uint8), size=(16, 12), index=index))
    if not active:
        session.stop_recording(recording_id)
    return str(recording_id)


def manifest(path: Path) -> dict[str, Any]:
    return json.loads((path / "manifest.json").read_text(encoding="utf-8"))


def test_save_open_after_session_close_and_saved_copy_is_immutable(session, tmp_path: Path) -> None:
    old_id = record(session)
    original_frame = session.recording_frame_at(old_id, 7)
    temp_dir = Path(session._recordings_dir)
    target = tmp_path / "标注项目"
    project = {
        "name": "苹果",
        "recordingId": old_id,
        "annotations": [{"index": 7}],
        "images": {"image-a": "data:image/jpeg;base64,a"},
    }
    assert session.save_annotation_project(str(target), [old_id], project) == {"path": str(target.resolve())}
    saved = manifest(target)
    assert saved == {"version": 1, "project": project, "recordings": {old_id: saved["recordings"][old_id]}}
    session.stop()
    assert not temp_dir.exists()

    controller = SyntheticController()
    controller.connect()
    reopened = DeviceSession(
        "synthetic:new-process", controller, Project(root=str(tmp_path / "flow2")).ensure(), lambda *_: None
    )
    try:
        result = reopened.open_annotation_project(str(target))
        new_id = result["recordingIds"][old_id]
        assert result["project"] == project  # Opaque metadata: no implicit rewriting of IDs.
        assert new_id != old_id
        assert reopened.recording_meta(new_id)["indices"] == [2, 7, 11]
        assert reopened.recording_frame_at(new_id, 7) == original_frame
        reopened.drop_recording_frames(new_id, [7])
        other_id = reopened.open_annotation_project(str(target))["recordingIds"][old_id]
        assert other_id not in (old_id, new_id)
        assert reopened.recording_meta(other_id)["indices"] == [2, 7, 11]
        reopened.delete_recording(new_id)
        assert (target / saved["recordings"][old_id]).is_file()
    finally:
        reopened.stop()


def test_repeated_save_commits_new_snapshots_without_removing_unrelated_files(session, tmp_path: Path) -> None:
    target = tmp_path / "project"
    target.mkdir()  # Native folder chooser can return an empty existing directory.
    old_id = record(session)
    session.save_annotation_project(str(target), [old_id, old_id], {"revision": 1})
    previous = manifest(target)
    unrelated = target / "notes.txt"
    unrelated.write_text("do not touch", encoding="utf-8")
    session.drop_recording_frames(old_id, [7])
    session.save_annotation_project(str(target), [old_id], {"revision": 2})
    latest = manifest(target)
    assert previous["recordings"] != latest["recordings"]
    assert unrelated.read_text(encoding="utf-8") == "do not touch"
    assert (target / previous["recordings"][old_id]).is_file()
    imported = session.open_annotation_project(str(target))
    assert imported["project"] == {"revision": 2}
    assert session.recording_meta(imported["recordingIds"][old_id])["indices"] == [2, 11]


def test_failed_repeated_save_preserves_previous_manifest(session, tmp_path: Path, monkeypatch) -> None:
    target = tmp_path / "project"
    old_id = record(session)
    session.save_annotation_project(str(target), [old_id], {"revision": 1})
    previous = (target / "manifest.json").read_bytes()
    files = set(target.iterdir())

    def fail_replace(*_):
        raise OSError("simulated commit failure")

    monkeypatch.setattr(bundles.os, "replace", fail_replace)
    with pytest.raises(OSError, match="commit failure"):
        session.save_annotation_project(str(target), [old_id], {"revision": 2})
    assert (target / "manifest.json").read_bytes() == previous
    assert set(target.iterdir()) == files


def test_active_unknown_and_closed_recordings_are_rejected(session, tmp_path: Path) -> None:
    target = tmp_path / "project"
    finished = record(session)
    active = record(session, active=True)
    with pytest.raises(RuntimeError, match="录制中"):
        session.save_annotation_project(str(target), [active], {})
    assert not target.exists()
    session.save_annotation_project(str(target), [finished], {})  # Different active recording is harmless.
    with pytest.raises(ValueError):
        session.save_annotation_project(str(target), ["a" * 32], {})
    session.stop()
    with pytest.raises(RuntimeError, match="关闭"):
        session.save_annotation_project(str(target), [], {})
    with pytest.raises(RuntimeError, match="关闭"):
        session.open_annotation_project(str(target))


@pytest.mark.parametrize("path", ["", "   ", "relative", "../escape", "bad\x00path"])
def test_invalid_paths(session, path: str) -> None:
    with pytest.raises(ValueError, match="path"):
        session.save_annotation_project(path, [], {})
    with pytest.raises(ValueError, match="path"):
        session.open_annotation_project(path)


def test_unrelated_nonempty_directory_file_and_missing_parent_are_rejected(session, tmp_path: Path) -> None:
    target = tmp_path / "unrelated"
    target.mkdir()
    important = target / "important.txt"
    important.write_text("keep", encoding="utf-8")
    with pytest.raises(ValueError, match="manifest"):
        session.save_annotation_project(str(target), [], {})
    assert important.read_text(encoding="utf-8") == "keep"
    with pytest.raises(ValueError, match="目录"):
        session.save_annotation_project(str(important), [], {})
    # 自动保存使用应用数据目录下的固定路径：父目录缺失时按需创建，不报错。
    nested = tmp_path / "auto" / "child"
    saved = session.save_annotation_project(str(nested), [], {})
    assert saved["path"] == str(nested.resolve())
    assert (nested / "manifest.json").is_file()
    with pytest.raises(ValueError, match="manifest"):
        session.open_annotation_project(str(tmp_path / "missing"))


@pytest.mark.parametrize(
    "change",
    [
        {"version": 2},
        {"version": True},
        {"project": []},
        {"recordings": []},
        {"recordings": {"bad-id": "recording.sqlite3"}},
        *[
            {"recordings": {"a" * 32: filename}}
            for filename in (
                "../outside.sqlite3",
                "..\\outside.sqlite3",
                "/outside.sqlite3",
                "C:\\outside.sqlite3",
                "sub/rec.sqlite3",
                "missing.sqlite3",
            )
        ],
    ],
)
def test_invalid_manifest_rejected_before_import(session, tmp_path: Path, change: dict[str, Any]) -> None:
    target = tmp_path / "project"
    target.mkdir()
    (target / "manifest.json").write_text(
        json.dumps({"version": 1, "project": {}, "recordings": {}, **change}), encoding="utf-8"
    )
    with pytest.raises(ValueError):
        session.open_annotation_project(str(target))
    assert session._recordings_dir is None


def test_malformed_and_duplicate_key_manifests(session, tmp_path: Path) -> None:
    target = tmp_path / "project"
    target.mkdir()
    for text in ("{", '{"version":1,"version":1,"project":{},"recordings":{}}'):
        (target / "manifest.json").write_text(text, encoding="utf-8")
        with pytest.raises(ValueError, match="manifest"):
            session.open_annotation_project(str(target))


@pytest.mark.parametrize("corruption", ["bytes", "schema", "row", "missing"])
def test_corrupt_recording_rolls_back_whole_import(session, tmp_path: Path, corruption: str) -> None:
    first = record(session)
    second = record(session)
    target = tmp_path / "project"
    session.save_annotation_project(str(target), [first, second], {})
    broken = target / manifest(target)["recordings"][second]
    if corruption == "bytes":
        broken.write_bytes(b"not sqlite")
    elif corruption == "missing":
        broken.unlink()
    else:
        with sqlite3.connect(broken) as db:
            db.execute("DROP TABLE frames" if corruption == "schema" else "UPDATE frames SET width = -1")
    before = set(Path(session._recordings_dir).iterdir())
    with pytest.raises(ValueError):
        session.open_annotation_project(str(target))
    assert set(Path(session._recordings_dir).iterdir()) == before


def test_invalid_metadata_types_and_size_limit(session, tmp_path: Path, monkeypatch) -> None:
    target = tmp_path / "project"
    for project in ([], None, {"nan": float("nan")}, {"unsupported": object()}):
        with pytest.raises(ValueError, match="project"):
            session.save_annotation_project(str(target), [], project)
    monkeypatch.setattr(bundles, "MAX_PROJECT_BYTES", 16)
    with pytest.raises(ValueError, match="256 MiB"):
        session.save_annotation_project(str(target), [], {"text": "a" * 20})
    assert not target.exists()


def test_symlink_escape_is_rejected(session, tmp_path: Path) -> None:
    target = tmp_path / "project"
    target.mkdir()
    outside = tmp_path / "outside.sqlite3"
    outside.write_bytes(b"not a recording")
    try:
        (target / "recording.sqlite3").symlink_to(outside)
    except OSError:
        pytest.skip("symlink creation needs Windows privilege")
    (target / "manifest.json").write_text(
        json.dumps({"version": 1, "project": {}, "recordings": {"a" * 32: "recording.sqlite3"}}), encoding="utf-8"
    )
    with pytest.raises(ValueError, match="项目目录"):
        session.open_annotation_project(str(target))


def test_save_uses_sqlite_backup_including_wal_pages(session, tmp_path: Path) -> None:
    old_id = record(session)
    source = Path(session._recording_path(old_id))
    with contextlib.closing(sqlite3.connect(source)) as writer:
        assert writer.execute("PRAGMA journal_mode=WAL").fetchone() == ("wal",)
        writer.execute("DELETE FROM frames WHERE idx = 7")
        writer.commit()
        assert Path(str(source) + "-wal").is_file()
        target = tmp_path / "project"
        session.save_annotation_project(str(target), [old_id], {})
    imported = session.open_annotation_project(str(target))["recordingIds"][old_id]
    assert session.recording_meta(imported)["indices"] == [2, 11]


def test_save_cannot_target_session_temporary_storage(session) -> None:
    old_id = record(session)
    target = Path(session._recordings_dir) / "would-be-deleted-on-close"
    with pytest.raises(ValueError, match="临时目录"):
        session.save_annotation_project(str(target), [old_id], {})
    assert not target.exists()


def test_bad_source_cannot_publish_partial_project(session, tmp_path: Path) -> None:
    good = record(session)
    bad = record(session)
    Path(session._recording_path(bad)).write_bytes(b"broken database")
    target = tmp_path / "project"
    with pytest.raises(ValueError, match="SQLite"):
        session.save_annotation_project(str(target), [good, bad], {})
    assert not target.exists()
    assert not list(tmp_path.glob(".gamepilot-project-*"))


def test_duplicate_recording_filenames_and_manifest_size_are_rejected(session, tmp_path: Path, monkeypatch) -> None:
    old_id = record(session)
    target = tmp_path / "project"
    session.save_annotation_project(str(target), [old_id], {})
    data = manifest(target)
    data["recordings"]["b" * 32] = data["recordings"][old_id]
    (target / "manifest.json").write_text(json.dumps(data), encoding="utf-8")
    with pytest.raises(ValueError, match="重复"):
        session.open_annotation_project(str(target))
    monkeypatch.setattr(bundles, "MAX_MANIFEST_BYTES", 16)
    with pytest.raises(ValueError, match="大小"):
        session.open_annotation_project(str(target))


def test_explicit_delegates_and_rpc_registration(session, tmp_path: Path, monkeypatch) -> None:
    for name in ("save_annotation_project", "open_annotation_project"):
        assert name in DeviceSession.__dict__
        assert inspect.signature(getattr(DeviceSession, name)) == inspect.signature(getattr(RecordingService, name))
    monkeypatch.setenv("GAMEPILOT_WORKSPACE_DIR", str(tmp_path / "workspace"))
    server = RpcServer(StringIO(), StringIO())
    server.sessions.sessions[session.device_id] = session
    target = str(tmp_path / "project")
    result = server._handlers["annotationProject.save"](
        {"deviceId": session.device_id, "path": target, "recordingIds": [], "project": {"empty": True}}
    )
    assert result == {"path": target}
    assert server._handlers["annotationProject.open"]({"deviceId": session.device_id, "path": target}) == {
        "project": {"empty": True},
        "recordingIds": {},
    }
    for params in (
        {},
        {"recordingIds": "bad", "project": {}},
        {"recordingIds": [1], "project": {}},
        {"recordingIds": [], "project": []},
    ):
        with pytest.raises(ValueError):
            server._handlers["annotationProject.save"]({"deviceId": session.device_id, "path": target, **params})
