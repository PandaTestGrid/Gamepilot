"""Active recording discovery is read-only and preserves explicit-ID metadata paging."""

from __future__ import annotations

from collections.abc import Iterator
from io import BytesIO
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


@pytest.fixture
def session(tmp_path: Path) -> Iterator[DeviceSession]:
    controller = SyntheticController()
    controller.connect()
    session = DeviceSession("dev", controller, Project(root=str(tmp_path)).ensure(), lambda *_: None)
    try:
        yield session
    finally:
        session.stop()


def add_frame(session: DeviceSession, index: int) -> None:
    image = np.full((12, 16, 3), index % 256, dtype=np.uint8)
    session._record_frame(Frame(image=image, size=(16, 12), index=index))


def meta_handler(session: DeviceSession) -> Any:
    class Manager:
        def get(self, device_id: str) -> DeviceSession:
            assert device_id == "dev"
            return session

    server = RpcServer(BytesIO(), BytesIO())
    server._handlers.clear()
    register(server, cast(Any, Manager()))
    return server._handlers["recording.meta"]


def test_status_without_active_recording_has_no_storage_side_effects(session: DeviceSession) -> None:
    assert session.recording_status() == {"active": False}
    assert session._recording_id is None
    assert session._recording_db is None
    assert session._recordings_dir is None


def test_status_preserves_active_writer_and_sampling(session: DeviceSession) -> None:
    started = session.start_recording(3)
    recording_id = started["recordingId"]
    db = session._recording_db
    assert session.recording_status() == {**started, "sampleEvery": 3}
    add_frame(session, 10)
    add_frame(session, 12)
    assert session.recording_status() == {
        "recordingId": recording_id,
        "active": True,
        "count": 1,
        "firstIndex": 10,
        "lastIndex": 10,
        "sampleEvery": 3,
    }
    assert session._recording_db is db
    assert session._recording_id == recording_id
    add_frame(session, 18)
    add_frame(session, 25)
    assert session.recording_meta(recording_id)["indices"] == [10, 25]
    assert session.recording_status()["lastIndex"] == 25
    with pytest.raises(RuntimeError, match="正在进行"):
        session.start_recording()
    session.stop_recording(recording_id)
    assert session.recording_status() == {"active": False}
    assert session.recording_meta(recording_id)["count"] == 2
    session.stop()
    assert session.recording_status() == {"active": False}


def test_rpc_discovers_active_recording_and_preserves_explicit_id_paging(session: DeviceSession) -> None:
    handler = meta_handler(session)
    assert handler({"deviceId": "dev"}) == {"active": False}
    recording_id = session.start_recording(2)["recordingId"]
    for index in [10, 12, 18, 25, 30]:
        add_frame(session, index)
    assert handler({"deviceId": "dev"}) == {
        "recordingId": recording_id,
        "active": True,
        "count": 3,
        "firstIndex": 10,
        "lastIndex": 30,
        "sampleEvery": 2,
    }
    page = handler({"deviceId": "dev", "recordingId": recording_id, "afterIndex": 10, "limit": 1})
    assert page["indices"] == [18]
    assert page["hasMore"] is True
    assert page["nextAfterIndex"] == 18
    session.stop_recording(recording_id)
    assert handler({"deviceId": "dev"}) == {"active": False}
    assert handler({"deviceId": "dev", "recordingId": recording_id})["indices"] == [10, 18, 30]


@pytest.mark.parametrize("recording_id", [None, "", False, 123])
def test_rpc_rejects_invalid_explicit_recording_id(session: DeviceSession, recording_id: object) -> None:
    with pytest.raises(ValueError, match="recordingId"):
        meta_handler(session)({"deviceId": "dev", "recordingId": recording_id})


@pytest.mark.parametrize("params", [{"afterIndex": True}, {"limit": False}, {"limit": 0}])
def test_rpc_preserves_explicit_meta_parameter_validation(session: DeviceSession, params: dict[str, Any]) -> None:
    recording_id = session.start_recording()["recordingId"]
    with pytest.raises(ValueError):
        meta_handler(session)({"deviceId": "dev", "recordingId": recording_id, **params})
