"""RPC restart roundtrip uses managed media, never a connected device session."""

from pathlib import Path
from typing import Any

import pytest

from gamepilot.core.training import training_datasets
from gamepilot.rpc import recording
from gamepilot.rpc import training_datasets as rpc_datasets
from gamepilot.rpc.session import SessionManager
from tests.training.test_training_dataset_recordings import record, sessions  # noqa: F401


class Server:
    def __init__(self) -> None:
        self.methods: dict[str, Any] = {}

    def method(self, name: str) -> Any:
        def register(handler: Any) -> Any:
            self.methods[name] = handler
            return handler
        return register


class OfflineManager(SessionManager):
    def _restore(self) -> None:
        pass

    def get(self, device_id: str) -> Any:
        pytest.fail(f"offline RPC accessed physical session: {device_id}")


def test_offline_rpc_load_frame_drop_save_reload_release(sessions) -> None:  # noqa: F811
    original = sessions()
    take = record(original, "offline")
    dataset_id = training_datasets.create("restart")["id"]
    empty = {"images": [], "annotations": []}
    training_datasets.save(dataset_id, empty, recordings=[take], session=original)
    original.stop()
    server = Server()
    manager = OfflineManager(lambda *_: None)
    rpc_datasets.register(server, manager)
    recording.register(server, manager)
    methods = server.methods
    loaded = methods["training.dataset.load"]({"id": dataset_id, "deviceId": "android:127.0.0.1:16384"})
    token = loaded["mediaSessionId"]
    assert token == loaded["deviceId"]
    assert manager.sessions == {}
    original_id = take["recordingId"]
    take = loaded["recordings"][0]
    # 只读挂载：ID 保持 identity、没有临时副本，也没有整包复制。
    assert take["recordingId"] == original_id
    media = manager.get_media_session(token)
    assert media._recordings_dir is None
    bundle_dir = training_datasets._directory(dataset_id) / training_datasets._read(dataset_id)["recordingBundle"]
    request = {"deviceId": token, "recordingId": take["recordingId"]}
    assert Path(media._recording_path(take["recordingId"])) == next(bundle_dir.glob("*.sqlite3")).resolve()
    assert methods["recording.frameAt"]({**request, "index": 7})["index"] == 7
    assert methods["recording.meta"](request)["indices"] == [2, 7, 11]
    assert methods["recording.dropFrames"]({**request, "indices": [7]})["indices"] == [2, 11]
    take["indices"] = [2, 11]
    methods["training.dataset.save"]({"id": dataset_id, "deviceId": token,
                                      "annotationSnapshot": empty, "recordings": [take]})
    again = methods["training.dataset.load"]({"id": dataset_id})
    restored = again["recordings"][0]
    assert restored["indices"] == [2, 11]
    assert methods["recording.meta"]({"deviceId": again["mediaSessionId"],
                                      "recordingId": restored["recordingId"]})["indices"] == [2, 11]
    imported_dir = Path(manager.get_media_session(token)._recordings_dir)
    methods["training.dataset.release"]({"mediaSessionId": token})
    methods["training.dataset.release"]({"mediaSessionId": token})
    assert not imported_dir.exists()  # 只删 COW 私有副本
    assert bundle_dir.is_dir()  # 数据集 bundle 永不随 release 删除
    manager.close_media_session(again["mediaSessionId"])


def test_media_adopts_finished_live_take_without_deleting_source(sessions) -> None:  # noqa: F811
    manager = OfflineManager(lambda *_: None)
    source = sessions()
    manager.sessions["real"] = source
    take = record(source, "new live")
    token = manager.create_media_session().media_session_id
    media = manager.resolve_recording_session(token, take["recordingId"])
    assert media is manager.get_media_session(token)
    assert media._recording_path(take["recordingId"]) != source._recording_path(take["recordingId"])
    media.drop_recording_frames(take["recordingId"], [7])
    assert source.recording_meta(take["recordingId"])["indices"] == [2, 7, 11]
    manager.sessions.clear()
    assert manager.resolve_recording_session(token, take["recordingId"]).recording_meta(
        take["recordingId"],
    )["indices"] == [2, 11]
    manager.close_media_session(token)


def test_active_media_reads_do_not_adopt_and_save_rejects_without_commit(sessions) -> None:  # noqa: F811
    manager = OfflineManager(lambda *_: None)
    source = sessions()
    manager.sessions["real"] = source
    active_id = source.start_recording()["recordingId"]
    media = manager.create_media_session()
    assert manager.resolve_recording_session(media.media_session_id, active_id) is source
    assert media._recordings_dir is None
    dataset_id = training_datasets.create("active")["id"]
    manifest = training_datasets._directory(dataset_id) / "dataset.json"
    before = manifest.read_bytes()
    server = Server()
    rpc_datasets.register(server, manager)
    with pytest.raises(RuntimeError, match="录制中"):
        server.methods["training.dataset.save"]({
            "id": dataset_id, "deviceId": media.media_session_id,
            "annotationSnapshot": {"images": [], "annotations": []},
            "recordings": [{"id": "active", "recordingId": active_id, "label": "active",
                            "indices": [], "createdAt": 1}],
        })
    assert manifest.read_bytes() == before
    manager.close_media_session(media.media_session_id)


def test_failed_load_closes_created_media_session() -> None:
    manager = OfflineManager(lambda *_: None)
    server = Server()
    rpc_datasets.register(server, manager)
    with pytest.raises(ValueError):
        server.methods["training.dataset.load"]({"id": "bad", "deviceId": "stale"})
    assert manager.media_sessions == {}
