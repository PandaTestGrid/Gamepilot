"""时间轴缩略图：降采样、磁盘缓存、只读 bundle 也能出图。"""

from __future__ import annotations

import base64
from pathlib import Path
from typing import Any, cast

import cv2
import numpy as np
import pytest

from gamepilot.config import config_dir
from gamepilot.core.frame import Frame
from gamepilot.core.training import training_datasets
from gamepilot.devices.synthetic_test import SyntheticController
from gamepilot.project import Project
from gamepilot.rpc import recording as recording_rpc
from gamepilot.rpc.dataset_media import DatasetMediaSession
from gamepilot.rpc.stdio import RpcServer
from gamepilot.session import DeviceSession


def make_session(tmp_path: Path, device_id: str = "synthetic:thumbs") -> DeviceSession:
    controller = SyntheticController()
    controller.connect()
    return DeviceSession(device_id, controller, Project(root=str(tmp_path / "flow")).ensure(), lambda *_: None)


def record_frames(session: DeviceSession, indices: list[int], size: tuple[int, int] = (320, 240)) -> str:
    recording_id: str = session.start_recording()["recordingId"]
    for index in indices:
        image = np.full((size[1], size[0], 3), index * 7 % 256, dtype=np.uint8)
        image[: size[1] // 2] = (index * 31) % 256
        session._record_frame(Frame(image=image, size=size, index=index))
    session.stop_recording(recording_id)
    return recording_id


def decode_dimensions(jpeg_base64: str) -> tuple[int, int]:
    image = cv2.imdecode(np.frombuffer(base64.b64decode(jpeg_base64), np.uint8), cv2.IMREAD_COLOR)
    assert image is not None
    return int(image.shape[1]), int(image.shape[0])


def thumb_path(recording_id: str, edge: int, index: int) -> Path:
    return Path(config_dir()) / "recording-thumbs" / recording_id / str(edge) / f"{index}.jpg"


def test_thumb_downscales_long_edge_and_caches_on_disk(tmp_path: Path) -> None:
    session = make_session(tmp_path)
    try:
        recording_id = record_frames(session, [2, 5])
        first = session._recordings.recording_thumb_at(recording_id, 5, edge=64)
        assert first["requestedIndex"] == 5 and first["index"] == 5
        assert (first["width"], first["height"]) == (64, 48)
        assert decode_dimensions(first["jpeg"]) == (64, 48)
        cache = thumb_path(recording_id, 64, 5)
        assert cache.is_file()
        before = cache.read_bytes()
        mtime = cache.stat().st_mtime_ns

        second = session._recordings.recording_thumb_at(recording_id, 5, edge=64)
        assert second == first
        # 缓存命中不重写文件（缓存键含 recordingId+edge+index）。
        assert cache.read_bytes() == before
        assert cache.stat().st_mtime_ns == mtime
        # 不同 edge 是不同缓存键。
        other = session._recordings.recording_thumb_at(recording_id, 5, edge=160)
        assert (other["width"], other["height"]) == (160, 120)
    finally:
        session.stop()


def test_thumb_default_edge_and_no_upscale(tmp_path: Path) -> None:
    session = make_session(tmp_path)
    try:
        recording_id = record_frames(session, [1], size=(80, 40))
        thumb = session._recordings.recording_thumb_at(recording_id, 1)
        assert (thumb["width"], thumb["height"]) == (80, 40)  # 比 160 小，不放大
        assert thumb_path(recording_id, 160, 1).is_file()
    finally:
        session.stop()


@pytest.mark.parametrize("edge", [0, 31, 513, 1000, True, False, 160.0, "160", None])
def test_thumb_rejects_invalid_edge(tmp_path: Path, edge: object) -> None:
    session = make_session(tmp_path)
    try:
        recording_id = record_frames(session, [1])
        with pytest.raises(ValueError, match="edge"):
            session._recordings.recording_thumb_at(recording_id, 1, edge=cast(Any, edge))
    finally:
        session.stop()


@pytest.mark.parametrize("index", [True, False, -1, 1.0, "1", None])
def test_thumb_rejects_invalid_index(tmp_path: Path, index: object) -> None:
    session = make_session(tmp_path)
    try:
        recording_id = record_frames(session, [1])
        with pytest.raises(ValueError, match="index"):
            session._recordings.recording_thumb_at(recording_id, cast(Any, index))
    finally:
        session.stop()


def test_thumb_missing_frame_and_cache_cleanup_on_delete(tmp_path: Path) -> None:
    session = make_session(tmp_path)
    try:
        recording_id = record_frames(session, [3])
        session._recordings.recording_thumb_at(recording_id, 3, edge=64)
        cache_dir = Path(config_dir()) / "recording-thumbs" / recording_id
        assert cache_dir.is_dir()
        with pytest.raises(ValueError, match="不存在"):
            session._recordings.recording_thumb_at(recording_id, 99)
        session.delete_recording(recording_id)
        assert not cache_dir.exists()
    finally:
        session.stop()


def test_readonly_bundle_thumb_works_without_copy(tmp_path: Path) -> None:
    source = make_session(tmp_path)
    try:
        recording_id = record_frames(source, [4])
        dataset_id = training_datasets.create("thumb-bundle")["id"]
        take = {"id": "take", "recordingId": recording_id, "label": "take",
                "indices": [4], "createdAt": 1.0, "fps": 8.0}
        training_datasets.save(dataset_id, {"images": [], "annotations": []}, recordings=[take], session=source)
        bundle = training_datasets._directory(dataset_id) / training_datasets._read(dataset_id)["recordingBundle"]
        bundle_file = next(bundle.glob("*.sqlite3"))
        before = bundle_file.read_bytes()

        media = DatasetMediaSession()
        loaded = training_datasets.load(dataset_id, session=media)
        mounted = loaded["recordings"][0]["recordingId"]
        assert mounted == recording_id  # 只读挂载保持 identity
        assert media._recordings_dir is None
        assert media._recording_path(mounted) == str(bundle_file.resolve())

        thumb = media.recording_thumb_at(mounted, 4, edge=64)
        assert (thumb["width"], thumb["height"]) == (64, 48)
        assert bundle_file.read_bytes() == before  # 生成缩略图不修改 bundle
        media.close()
    finally:
        source.stop()


class ThumbManager:
    def __init__(self) -> None:
        self.calls: list[tuple[str, int, int]] = []

    def get(self, device_id: str) -> ThumbManager:
        assert device_id == "dev"
        return self

    def recording_thumb_at(self, recording_id: str, index: int, *, edge: int = 160) -> dict[str, Any]:
        self.calls.append((recording_id, index, edge))
        return {"requestedIndex": index, "index": index, "jpeg": "", "width": 160, "height": 90}


def test_rpc_registers_thumb_with_default_and_custom_edge() -> None:
    server = RpcServer(__import__("io").BytesIO(), __import__("io").BytesIO())
    server._handlers.clear()
    manager = ThumbManager()
    recording_rpc.register(server, cast(Any, manager))
    handler = server._handlers["recording.thumbAt"]
    handler({"deviceId": "dev", "recordingId": "a" * 32, "index": 7})
    handler({"deviceId": "dev", "recordingId": "a" * 32, "index": 8, "edge": 64})
    assert manager.calls == [("a" * 32, 7, 160), ("a" * 32, 8, 64)]


@pytest.mark.parametrize("params", [
    {"index": True},
    {"index": 1.5},
    {"index": "1"},
    {"index": 1, "edge": 8},
    {"index": 1, "edge": 1000},
    {"index": 1, "edge": True},
])
def test_rpc_rejects_invalid_thumb_params(params: dict[str, Any]) -> None:
    server = RpcServer(__import__("io").BytesIO(), __import__("io").BytesIO())
    server._handlers.clear()
    manager = ThumbManager()
    recording_rpc.register(server, cast(Any, manager))
    with pytest.raises(ValueError):
        server._handlers["recording.thumbAt"]({"deviceId": "dev", "recordingId": "a" * 32, **params})
    assert manager.calls == []
