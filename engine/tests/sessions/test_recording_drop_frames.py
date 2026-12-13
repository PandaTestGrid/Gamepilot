"""时间轴框选删除：只删指定帧行，未知帧号忽略，录制中的一段拒绝编辑。"""

from __future__ import annotations

import inspect
from io import StringIO
from pathlib import Path
from typing import Any, cast

import numpy as np
import pytest

from gamepilot.core.frame import Frame
from gamepilot.devices.synthetic_test import SyntheticController
from gamepilot.project import Project
from gamepilot.rpc.recording import register
from gamepilot.rpc.stdio import RpcServer
from gamepilot.session import DeviceSession
from gamepilot.sessions.recordings import MAX_DROP_FRAMES, RecordingService

RECORDING_ID = "0123456789abcdef0123456789abcdef"


def make_session(tmp_path: Path) -> DeviceSession:
    controller = SyntheticController()
    controller.connect()
    return DeviceSession("synthetic:drop-frames", controller, Project(root=str(tmp_path)).ensure(), lambda *_: None)


def add_frame(session: DeviceSession, index: int) -> None:
    image = np.full((12, 16, 3), index % 256, dtype=np.uint8)
    session._record_frame(Frame(image=image, size=(16, 12), index=index))


def record_frames(session: DeviceSession, indices: list[int], *, stop: bool = True) -> str:
    recording_id: str = session.start_recording()["recordingId"]
    for index in indices:
        add_frame(session, index)
    if stop:
        session.stop_recording(recording_id)
    return recording_id


def test_drop_middle_frames_keeps_ends_and_returns_remaining_indices(tmp_path: Path) -> None:
    session = make_session(tmp_path)
    try:
        recording_id = record_frames(session, [1, 2, 3, 4, 5, 6])
        result = session.drop_recording_frames(recording_id, [2, 3])
        assert result == {
            "recordingId": recording_id,
            "removed": 2,
            "count": 4,
            "firstIndex": 1,
            "lastIndex": 6,
            "indices": [1, 4, 5, 6],
        }
        # 时间轴直接替换：meta 与单帧读取都不再看到被删的帧。
        assert session.recording_meta(recording_id)["indices"] == [1, 4, 5, 6]
        with pytest.raises(ValueError, match="不存在"):
            session.recording_frame_at(recording_id, 3)
    finally:
        session.stop()


def test_duplicate_indices_are_deduplicated(tmp_path: Path) -> None:
    session = make_session(tmp_path)
    try:
        recording_id = record_frames(session, [2, 4, 6, 8])
        result = session.drop_recording_frames(recording_id, [4, 4, 6, 6, 4])
        assert result["removed"] == 2
        assert result["indices"] == [2, 8]
        assert session.recording_meta(recording_id)["indices"] == [2, 8]
    finally:
        session.stop()


def test_unknown_indices_are_ignored_idempotently(tmp_path: Path) -> None:
    session = make_session(tmp_path)
    try:
        recording_id = record_frames(session, [1, 3, 5])
        first = session.drop_recording_frames(recording_id, [3, 999, -7])
        assert first["removed"] == 1
        assert first["indices"] == [1, 5]
        # 再删一次同样的帧号：没有可删的行，但不报错（幂等）。
        again = session.drop_recording_frames(recording_id, [3])
        assert again["removed"] == 0
        assert again["count"] == 2
        assert again["indices"] == [1, 5]
    finally:
        session.stop()


@pytest.mark.parametrize(
    "indices",
    [
        [],
        [1.5],
        [True],
        [False],
        ["2"],
        [1, None],
        [1, 2.0],
        (1.5,),
        5,
        None,
        "1",
        {"indices": 1},
    ],
)
def test_invalid_indices_are_rejected_without_touching_the_recording(tmp_path: Path, indices: object) -> None:
    session = make_session(tmp_path)
    try:
        recording_id = record_frames(session, [1, 2, 3])
        with pytest.raises(ValueError, match="indices"):
            session.drop_recording_frames(recording_id, indices)  # type: ignore[arg-type]
        assert session.recording_meta(recording_id)["indices"] == [1, 2, 3]
    finally:
        session.stop()


def test_too_many_indices_are_rejected(tmp_path: Path) -> None:
    session = make_session(tmp_path)
    try:
        recording_id = record_frames(session, [1, 2])
        with pytest.raises(ValueError, match="indices"):
            session.drop_recording_frames(recording_id, list(range(MAX_DROP_FRAMES + 1)))
        assert session.recording_meta(recording_id)["count"] == 2
    finally:
        session.stop()


def test_live_recording_rejects_frame_deletion(tmp_path: Path) -> None:
    session = make_session(tmp_path)
    try:
        recording_id = session.start_recording()["recordingId"]
        add_frame(session, 4)
        with pytest.raises(RuntimeError, match="录制中不能删除帧"):
            session.drop_recording_frames(recording_id, [4])
        # 写入与删除不竞争：帧还在，且录制还能正常收尾。
        assert session.recording_meta(recording_id)["indices"] == [4]
        session.stop_recording(recording_id)
        assert session.drop_recording_frames(recording_id, [4])["count"] == 0
    finally:
        session.stop()


def test_dropping_every_frame_leaves_an_empty_timeline(tmp_path: Path) -> None:
    session = make_session(tmp_path)
    try:
        recording_id = record_frames(session, [5, 7, 9])
        result = session.drop_recording_frames(recording_id, [9, 5, 7])
        assert result["removed"] == 3
        assert result["count"] == 0
        assert result["firstIndex"] == 0
        assert result["lastIndex"] == 0
        assert result["indices"] == []
        meta = session.recording_meta(recording_id)
        assert meta["count"] == 0 and meta["indices"] == []
    finally:
        session.stop()


def test_finished_recording_is_editable_while_another_is_live(tmp_path: Path) -> None:
    session = make_session(tmp_path)
    try:
        old_id = record_frames(session, [1, 2, 3])
        live_id = record_frames(session, [10, 11], stop=False)
        result = session.drop_recording_frames(old_id, [2])
        assert result["indices"] == [1, 3]
        assert session.recording_meta(live_id)["indices"] == [10, 11]
        session.stop_recording(live_id)
    finally:
        session.stop()


def test_invalid_recording_id_and_closed_session_are_rejected(tmp_path: Path) -> None:
    session = make_session(tmp_path)
    try:
        record_frames(session, [1])
        with pytest.raises(ValueError, match="无效"):
            session.drop_recording_frames("../outside", [1])
        session.stop()
        with pytest.raises(RuntimeError, match="关闭"):
            session.drop_recording_frames(RECORDING_ID, [1])
    finally:
        session.stop()


def test_session_delegate_matches_service_signature() -> None:
    assert inspect.signature(DeviceSession.drop_recording_frames) == inspect.signature(RecordingService.drop_frames)


def test_session_delegate_forwards_to_the_service(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    session = make_session(tmp_path)
    calls: list[tuple[str, list[int]]] = []
    try:
        recording_id = record_frames(session, [1, 2, 3])
        original = session._recordings.drop_frames

        def spy(recording_id_value: str, indices: Any) -> dict[str, Any]:
            calls.append((recording_id_value, list(indices)))
            return original(recording_id_value, indices)

        monkeypatch.setattr(session._recordings, "drop_frames", spy)
        assert session.drop_recording_frames(recording_id, [2])["removed"] == 1
        assert calls == [(recording_id, [2])]
    finally:
        session.stop()


class DropManager:
    """RPC 边界替身：只记录转发内容，校验失败时不应被调用。"""

    def __init__(self) -> None:
        self.calls: list[tuple[str, list[int]]] = []

    def get(self, device_id: str) -> DropManager:
        assert device_id == "dev"
        return self

    def drop_recording_frames(self, recording_id: str, indices: list[int]) -> dict[str, Any]:
        self.calls.append((recording_id, list(indices)))
        return {"recordingId": recording_id, "removed": len(indices)}


def make_rpc(manager: DropManager) -> RpcServer:
    server = RpcServer(StringIO(), StringIO())
    server._handlers.clear()
    register(server, cast(Any, manager))
    return server


def test_rpc_registers_recording_drop_frames_and_forwards_params() -> None:
    manager = DropManager()
    server = make_rpc(manager)
    handler = server._handlers["recording.dropFrames"]
    assert handler({"deviceId": "dev", "recordingId": RECORDING_ID, "indices": [2, 3]}) == {
        "recordingId": RECORDING_ID,
        "removed": 2,
    }
    assert manager.calls == [(RECORDING_ID, [2, 3])]


@pytest.mark.parametrize(
    "indices",
    [
        [],
        [True],
        [False],
        [1.5],
        [2.0],
        ["3"],
        [1, None],
        None,
        5,
        "1",
    ],
)
def test_rpc_rejects_bool_float_and_non_array_indices(indices: object) -> None:
    manager = DropManager()
    server = make_rpc(manager)
    with pytest.raises(ValueError, match="indices"):
        server._handlers["recording.dropFrames"]({"deviceId": "dev", "recordingId": RECORDING_ID, "indices": indices})
    assert manager.calls == []
