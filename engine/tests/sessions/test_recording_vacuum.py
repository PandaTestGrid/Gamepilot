"""删帧/停止录制后的 VACUUM：回收 freelist，失败不抛出。"""

from __future__ import annotations

import contextlib
import sqlite3
from pathlib import Path

import numpy as np
import pytest

from gamepilot.core.frame import Frame
from gamepilot.devices.synthetic_test import SyntheticController
from gamepilot.project import Project
from gamepilot.session import DeviceSession
from gamepilot.sessions import recordings as recording_module


def make_session(tmp_path: Path) -> DeviceSession:
    controller = SyntheticController()
    controller.connect()
    return DeviceSession("synthetic:vacuum", controller, Project(root=str(tmp_path)).ensure(), lambda *_: None)


def add_frames(session: DeviceSession, count: int) -> str:
    recording_id: str = session.start_recording()["recordingId"]
    rng = np.random.default_rng(11)
    for index in range(1, count + 1):
        image = rng.integers(0, 256, (240, 320, 3), dtype=np.uint8)
        session._record_frame(Frame(image=image, size=(320, 240), index=index))
    return recording_id


def freelist_count(path: str) -> int:
    with contextlib.closing(sqlite3.connect(path)) as db:
        return int(db.execute("PRAGMA freelist_count").fetchone()[0])


def test_drop_frames_vacuums_freelist_and_keeps_data(tmp_path: Path) -> None:
    session = make_session(tmp_path)
    try:
        recording_id = add_frames(session, 40)
        session.stop_recording(recording_id)
        path = session._recording_path(recording_id)
        size_before = Path(path).stat().st_size
        dropped = [index for index in range(1, 40)]
        result = session.drop_recording_frames(recording_id, dropped)
        assert result["count"] == 1
        assert result["indices"] == [40]
        # VACUUM 之后空闲页清零，文件缩小；剩余帧仍可精确读取。
        assert freelist_count(path) == 0
        assert Path(path).stat().st_size < size_before
        assert session.recording_frame_at(recording_id, 40)["index"] == 40
        with pytest.raises(ValueError, match="不存在"):
            session.recording_frame_at(recording_id, 1)
    finally:
        session.stop()


def test_stop_recording_runs_vacuum(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    session = make_session(tmp_path)
    calls: list[str] = []
    original = recording_module._vacuum

    def spy(path: str) -> None:
        calls.append(path)
        original(path)

    monkeypatch.setattr(recording_module, "_vacuum", spy)
    try:
        recording_id = add_frames(session, 3)
        session.stop_recording(recording_id)
        assert calls == [session._recording_path(recording_id)]
        assert freelist_count(session._recording_path(recording_id)) == 0
    finally:
        session.stop()


def test_vacuum_failure_is_logged_not_raised(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    session = make_session(tmp_path)
    try:
        recording_id = add_frames(session, 2)

        def broken_connect(*_args, **_kwargs):
            raise sqlite3.Error("injected vacuum failure")

        monkeypatch.setattr("gamepilot.sessions.recordings.sqlite3.connect", broken_connect)
        recording_module._vacuum(str(tmp_path / "missing.sqlite3"))  # 直接调用也不抛
        result = session.stop_recording(recording_id)  # 不因 VACUUM 失败而报错
        assert result["active"] is False
        assert result["count"] == 2
    finally:
        monkeypatch.undo()
        session.stop()
