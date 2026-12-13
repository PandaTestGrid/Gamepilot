"""Read-only duplicate scan, strict RPC boundary and conservative corrupt-frame handling."""

from __future__ import annotations

import sqlite3
from collections.abc import Iterator
from io import BytesIO, StringIO
from pathlib import Path
from typing import Any, cast

import pytest
from PIL import Image

from gamepilot.devices.synthetic_test import SyntheticController
from gamepilot.project import Project
from gamepilot.protocol import METHOD_RECORDING_FIND_DUPLICATES
from gamepilot.rpc.recording import register
from gamepilot.rpc.stdio import RpcServer
from gamepilot.session import DeviceSession


@pytest.fixture
def session(tmp_path: Path) -> Iterator[DeviceSession]:
    controller = SyntheticController()
    controller.connect()
    value = DeviceSession("synthetic:duplicates", controller, Project(root=str(tmp_path)).ensure(), lambda *_: None)
    try:
        yield value
    finally:
        value.stop()


def image_bytes(color: int | tuple[int, int, int], size: tuple[int, int] = (128, 96)) -> bytes:
    output = BytesIO()
    rgb = (color, color, color) if isinstance(color, int) else color
    Image.new("RGB", size, rgb).save(output, format="PNG")
    return output.getvalue()


def recording(session: DeviceSession, frames: list[tuple[int, bytes]], *, active: bool = False) -> str:
    recording_id: str = session.start_recording()["recordingId"]
    with session._recording_lock:
        assert session._recording_db is not None
        session._recording_db.executemany("INSERT INTO frames VALUES (?, ?, 128, 96, 0)", frames)
        session._recording_db.commit()
    if not active:
        session.stop_recording(recording_id)
    return recording_id


def test_scan_compares_previous_retained_frame_and_preserves_storage(session: DeviceSession) -> None:
    # 0->20 and 20->40 both pass 0.9, but 0->40 does not: duplicate frames
    # must NOT move the retained reference. Insert unsorted, noncontiguous indices.
    recording_id = recording(
        session, [(30, image_bytes(40)), (10, image_bytes(0)), (20, image_bytes(20)), (70, image_bytes(40))]
    )
    path = Path(session._recording_path(recording_id))
    before = path.read_bytes()
    assert session.find_recording_duplicates(recording_id, 0.9) == {"indices": [20, 70], "scanned": 4}
    assert path.read_bytes() == before
    assert session.recording_meta(recording_id)["indices"] == [10, 20, 30, 70]
    assert session.recording_frame_at(recording_id, 20)["index"] == 20


@pytest.mark.parametrize("threshold, expected", [(0, [2, 3, 4]), (1, [3])])
def test_threshold_endpoints(session: DeviceSession, threshold: float, expected: list[int]) -> None:
    recording_id = recording(
        session, [(1, image_bytes(0)), (2, image_bytes(255)), (3, image_bytes(255)), (4, image_bytes(254))]
    )
    assert session.find_recording_duplicates(recording_id, threshold) == {"indices": expected, "scanned": 4}


def test_similarity_is_inclusive_rgb_mae_not_grayscale(session: DeviceSession) -> None:
    recording_id = recording(session, [(1, image_bytes((255, 0, 0))), (2, image_bytes((0, 255, 0)))])
    boundary = 1.0 - 170.0 / 255.0
    assert session.find_recording_duplicates(recording_id, boundary)["indices"] == [2]
    assert session.find_recording_duplicates(recording_id, boundary + 1e-10)["indices"] == []


def test_resizes_rgb_before_comparison(session: DeviceSession) -> None:
    recording_id = recording(session, [(1, image_bytes(45, (200, 80))), (2, image_bytes(45, (80, 200)))])
    assert session.find_recording_duplicates(recording_id, 1) == {"indices": [2], "scanned": 2}


@pytest.mark.parametrize("frames, expected", [([], []), ([(8, image_bytes(20))], [])])
def test_empty_and_single_frame(session: DeviceSession, frames: list[tuple[int, bytes]], expected: list[int]) -> None:
    recording_id = recording(session, frames)
    assert session.find_recording_duplicates(recording_id, 0) == {"indices": expected, "scanned": len(frames)}


@pytest.mark.parametrize("threshold", [0, 1])
def test_corrupt_images_are_retained_and_break_comparison_chain(session: DeviceSession, threshold: float) -> None:
    recording_id = recording(
        session,
        [
            (1, b""),
            (2, image_bytes(0)),
            (3, image_bytes(0)),
            (4, b"not an image"),
            (5, image_bytes(0)),
            (6, image_bytes(0)),
        ],
    )
    path = Path(session._recording_path(recording_id))
    before = path.read_bytes()
    assert session.find_recording_duplicates(recording_id, threshold) == {"indices": [3, 6], "scanned": 6}
    assert path.read_bytes() == before


def test_active_recording_is_rejected_but_other_finished_recording_is_scannable(session: DeviceSession) -> None:
    finished_id = recording(session, [(1, image_bytes(0)), (2, image_bytes(0))])
    active_id = recording(session, [(5, image_bytes(0))], active=True)
    with pytest.raises(RuntimeError, match="录制中"):
        session.find_recording_duplicates(active_id, 0)
    assert session.recording_meta(active_id)["indices"] == [5]
    assert session.find_recording_duplicates(finished_id, 1) == {"indices": [2], "scanned": 2}


@pytest.mark.parametrize(
    "value", [None, True, False, "0.9", [], {}, -0.01, 1.01, float("nan"), float("inf"), float("-inf"), 10**1000]
)
def test_invalid_threshold_is_rejected(session: DeviceSession, value: Any) -> None:
    recording_id = recording(session, [(1, image_bytes(0))])
    with pytest.raises(ValueError, match="threshold"):
        session.find_recording_duplicates(recording_id, value)
    assert session.recording_meta(recording_id)["count"] == 1


@pytest.mark.parametrize("value", [None, 42, True, "", "../outside", "a" * 32, "A" * 32])
def test_invalid_or_missing_recording_does_not_create_files(session: DeviceSession, value: Any) -> None:
    recording(session, [])
    with pytest.raises(ValueError):
        session.find_recording_duplicates(value, 0.9)


def test_closed_session_rejected(session: DeviceSession) -> None:
    recording_id = recording(session, [])
    session.stop()
    with pytest.raises(RuntimeError, match="关闭"):
        session.find_recording_duplicates(recording_id, 0.9)


def test_read_only_database_connection(session: DeviceSession, monkeypatch: pytest.MonkeyPatch) -> None:
    recording_id = recording(session, [(1, image_bytes(0))])
    original = sqlite3.connect
    calls: list[tuple[str, bool]] = []

    def connect(database: str, *, uri: bool) -> sqlite3.Connection:
        calls.append((database, uri))
        return original(database, uri=uri)

    monkeypatch.setattr("gamepilot.sessions.recording_duplicates.sqlite3.connect", connect)
    assert session.find_recording_duplicates(recording_id, 1)["scanned"] == 1
    assert len(calls) == 1 and calls[0][0].endswith("?mode=ro") and calls[0][1]


class Manager:
    def __init__(self) -> None:
        self.calls: list[tuple[str, float]] = []

    def get(self, device_id: str) -> Manager:
        assert device_id == "dev"
        return self

    def find_recording_duplicates(self, recording_id: str, threshold: float) -> dict[str, Any]:
        self.calls.append((recording_id, threshold))
        return {"indices": [9], "scanned": 2}


def rpc_handler(manager: Manager) -> Any:
    server = RpcServer(StringIO(), StringIO())
    server._handlers.clear()
    register(server, cast(Any, manager))
    assert METHOD_RECORDING_FIND_DUPLICATES == "recording.findDuplicates"
    return server._handlers[METHOD_RECORDING_FIND_DUPLICATES]


def test_rpc_registered_and_forwards_exact_interface() -> None:
    manager = Manager()
    result = rpc_handler(manager)({"deviceId": "dev", "recordingId": "a" * 32, "threshold": 0.97})
    assert result == {"indices": [9], "scanned": 2}
    assert manager.calls == [("a" * 32, 0.97)]


@pytest.mark.parametrize(
    "params",
    [
        {},
        {"deviceId": "dev"},
        {"deviceId": "dev", "recordingId": "a" * 32},
        {"deviceId": 1, "recordingId": "a" * 32, "threshold": 0.9},
        {"deviceId": "dev", "recordingId": False, "threshold": 0.9},
        *(
            {"deviceId": "dev", "recordingId": "a" * 32, "threshold": value}
            for value in [None, True, "0.9", -1, 2, float("nan"), float("inf")]
        ),
    ],
)
def test_rpc_strict_params(params: dict[str, Any]) -> None:
    manager = Manager()
    with pytest.raises(ValueError):
        rpc_handler(manager)(params)
    assert manager.calls == []
