"""Snapshot deadlines bound SQLite retries and validation without publishing partial saves."""

from __future__ import annotations

import contextlib
import sqlite3
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from types import SimpleNamespace

import pytest

from gamepilot.core import annotation_projects as bundles


def recording(path: Path, *, rows: int = 3) -> None:
    with contextlib.closing(sqlite3.connect(path)) as db:
        db.execute(
            "CREATE TABLE frames (idx INTEGER PRIMARY KEY, jpeg BLOB NOT NULL, "
            "width INTEGER NOT NULL, height INTEGER NOT NULL, ts REAL NOT NULL)"
        )
        db.executemany(
            "INSERT INTO frames VALUES (?, ?, 16, 12, 1.0)", ((index, b"jpeg") for index in range(rows))
        )
        db.commit()


@pytest.fixture()
def session(tmp_path: Path):
    source = tmp_path / "source.sqlite3"
    recording(source)
    private = tmp_path / "private"
    private.mkdir()
    # Only the session fields used by the bundle service; no device threads needed.
    return SimpleNamespace(
        _recording_lock=threading.RLock(),
        _recordings_closed=False,
        _recordings_dir=str(private),
        _recording_id=None,
        _recording_path=lambda _: str(source),
    )


def test_locked_source_expires_and_releases_snapshot_and_bundle_locks(session, tmp_path: Path, monkeypatch) -> None:
    target = tmp_path / "project"
    recording_id = "a" * 32
    bundles.save_annotation_project(session, str(target), [recording_id], {"revision": 1})
    previous = {path.name: path.read_bytes() for path in target.iterdir()}
    monkeypatch.setattr(bundles, "_SNAPSHOT_TIMEOUT_SECONDS", 0.04)
    monkeypatch.setattr(bundles, "_BACKUP_RETRY_SLEEP_SECONDS", 0.001)
    with contextlib.closing(sqlite3.connect(session._recording_path(recording_id), timeout=0)) as writer:
        writer.execute("BEGIN EXCLUSIVE")
        started = time.monotonic()
        with pytest.raises(ValueError, match=r"超时.*重试"):
            bundles.save_annotation_project(session, str(target), [recording_id], {"revision": 2})
        assert time.monotonic() - started < 1.0
        assert {path.name: path.read_bytes() for path in target.iterdir()} == previous
        assert not list(tmp_path.glob(".gamepilot-project-*"))
        writer.rollback()
        # No leaked reader lock from the aborted backup.
        writer.execute("BEGIN EXCLUSIVE")
        writer.execute("UPDATE frames SET width = 17")
        writer.commit()
    # A different thread must acquire both locks; RLock reentry would hide a leak.
    monkeypatch.setattr(bundles, "_SNAPSHOT_TIMEOUT_SECONDS", 60.0)
    with ThreadPoolExecutor(max_workers=1) as pool:
        result = pool.submit(bundles.save_annotation_project, session, str(target), [recording_id], {"revision": 3})
        assert result.result(timeout=2) == {"path": str(target)}


def test_validation_deadline_interrupts_sqlite_and_clears_handler(tmp_path: Path, monkeypatch) -> None:
    source = tmp_path / "source.sqlite3"
    recording(source, rows=200)
    ticks = 0

    def monotonic() -> float:
        nonlocal ticks
        ticks += 1
        return float(ticks)

    monkeypatch.setattr(bundles, "time", SimpleNamespace(monotonic=monotonic))
    monkeypatch.setattr(bundles, "_VALIDATION_PROGRESS_STEPS", 1)
    with contextlib.closing(sqlite3.connect(source)) as db:
        with pytest.raises(ValueError, match="超时") as error:
            bundles._validate_recording(db, deadline=10.0)
        assert isinstance(error.value.__context__, sqlite3.OperationalError)
        # Clock stays expired: this full scan succeeds only if the handler was removed.
        assert db.execute("SELECT sum(idx) FROM frames").fetchone() == (19900,)
        db.execute("BEGIN EXCLUSIVE")
        db.rollback()


def test_validation_failure_clears_handler_without_weakening_data_checks(tmp_path: Path, monkeypatch) -> None:
    source = tmp_path / "invalid.sqlite3"
    recording(source)
    now = 0.0
    monkeypatch.setattr(bundles, "time", SimpleNamespace(monotonic=lambda: now))
    monkeypatch.setattr(bundles, "_VALIDATION_PROGRESS_STEPS", 1)
    with contextlib.closing(sqlite3.connect(source)) as db:
        db.execute("UPDATE frames SET width = -1")
        db.commit()
        with pytest.raises(ValueError, match="数据无效"):
            bundles._validate_recording(db, deadline=1.0)
        now = 2.0
        assert db.execute("SELECT count(*) FROM frames").fetchone() == (3,)


def test_backup_and_validation_share_deadline_and_do_not_publish(session, tmp_path: Path, monkeypatch) -> None:
    target = tmp_path / "project"
    recording_id = "a" * 32
    bundles.save_annotation_project(session, str(target), [recording_id], {"revision": 1})
    previous = {path.name: path.read_bytes() for path in target.iterdir()}
    now = 0.0
    validate = bundles._validate_recording
    deadlines = []

    def expire_in_validation(db, *, deadline):
        nonlocal now
        deadlines.append(deadline)
        now = deadline
        validate(db, deadline=deadline)

    monkeypatch.setattr(bundles, "time", SimpleNamespace(monotonic=lambda: now))
    monkeypatch.setattr(bundles, "_validate_recording", expire_in_validation)
    with pytest.raises(ValueError, match="超时"):
        bundles.save_annotation_project(session, str(target), [recording_id], {"revision": 2})
    assert deadlines == [bundles._SNAPSHOT_TIMEOUT_SECONDS]
    assert {path.name: path.read_bytes() for path in target.iterdir()} == previous
    assert not list(tmp_path.glob(".gamepilot-project-*"))


def test_healthy_snapshot_roundtrip(session, tmp_path: Path) -> None:
    target = tmp_path / "project"
    recording_id = "a" * 32
    project = {"name": "正常项目", "annotations": [{"index": 2}]}
    bundles.save_annotation_project(session, str(target), [recording_id], project)
    result = bundles.open_annotation_project(session, str(target))
    assert result["project"] == project
    new_id = result["recordingIds"][recording_id]
    assert new_id != recording_id
    imported = Path(session._recordings_dir) / f"{new_id}.sqlite3"
    with contextlib.closing(sqlite3.connect(imported)) as db:
        bundles._validate_recording(db)
        assert db.execute("SELECT idx, jpeg, width, height, ts FROM frames ORDER BY idx").fetchall() == [
            (index, b"jpeg", 16, 12, 1.0) for index in range(3)
        ]
