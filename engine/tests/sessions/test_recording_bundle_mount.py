"""不可变录像 bundle：只读挂载、copy-on-write、删除只解除映射、保存复用与 GC。"""

from __future__ import annotations

import json
import os
import time
from pathlib import Path
from typing import Any

import pytest

from gamepilot.core.training import training_dataset_recordings, training_datasets
from gamepilot.rpc import training_datasets as rpc_datasets
from gamepilot.rpc.dataset_media import DatasetMediaSession
from gamepilot.rpc.session import SessionManager
from tests.training.test_training_dataset_recordings import record, sessions  # noqa: F401

EMPTY = {"images": [], "annotations": []}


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


class LocalManager(SessionManager):
    def _restore(self) -> None:
        pass


def save_dataset(session, label: str = "take") -> tuple[str, dict[str, Any]]:
    take = record(session, label)
    dataset_id = training_datasets.create(label)["id"]
    training_datasets.save(dataset_id, EMPTY, recordings=[take], session=session)
    return dataset_id, take


def dataset_bundle(dataset_id: str) -> tuple[Path, Path, str]:
    directory = training_datasets._directory(dataset_id)
    relative = training_datasets._read(dataset_id)["recordingBundle"]
    return directory, directory / relative, relative


def bundle_files(directory: Path) -> list[str]:
    root = directory / "recordings"
    return sorted(path.name for path in root.iterdir() if path.is_dir())


def test_load_mounts_bundle_readonly_without_copy(sessions) -> None:  # noqa: F811
    source = sessions()
    try:
        dataset_id, take = save_dataset(source)
        _directory, bundle, _relative = dataset_bundle(dataset_id)
        recording_file = next(bundle.glob("*.sqlite3"))
        before = {path.name: path.read_bytes() for path in bundle.iterdir()}

        media = DatasetMediaSession()
        loaded = training_datasets.load(dataset_id, session=media)
        restored = loaded["recordings"][0]
        assert restored["recordingId"] == take["recordingId"]  # identity，不再重映射
        assert media._recordings_dir is None  # 没有临时副本
        assert media._readonly_recordings == {take["recordingId"]: str(recording_file.resolve())}
        assert Path(media._recording_path(take["recordingId"])) == recording_file.resolve()

        assert media.recording_meta(take["recordingId"])["indices"] == [2, 7, 11]
        assert media.recording_frame_at(take["recordingId"], 7)["index"] == 7
        assert {path.name: path.read_bytes() for path in bundle.iterdir()} == before
        assert recording_file.stat().st_size > 0
        media.close()
        assert recording_file.is_file()  # close 绝不删 bundle 文件
    finally:
        source.stop()


def test_drop_frames_copies_on_write_and_keeps_bundle(sessions) -> None:  # noqa: F811
    source = sessions()
    try:
        dataset_id, take = save_dataset(source)
        _directory, bundle, _relative = dataset_bundle(dataset_id)
        recording_file = next(bundle.glob("*.sqlite3"))
        before = recording_file.read_bytes()
        mtime = recording_file.stat().st_mtime_ns
        rid = take["recordingId"]

        media = DatasetMediaSession()
        training_datasets.load(dataset_id, session=media)
        assert media.drop_recording_frames(rid, [7])["indices"] == [2, 11]

        copied = Path(media._recording_path(rid))
        assert copied != recording_file.resolve()
        assert copied.parent == Path(media._recordings_dir).resolve()
        assert recording_file.read_bytes() == before
        assert recording_file.stat().st_mtime_ns == mtime
        with pytest.raises(ValueError, match="不存在"):
            media.recording_frame_at(rid, 7)
        assert media.recording_frame_at(rid, 2)["index"] == 2

        temporary = Path(media._recordings_dir)
        media.close()
        assert not temporary.exists()  # 只删会话私有副本
        assert recording_file.is_file()
    finally:
        source.stop()


def test_delete_mounted_recording_only_unmounts(sessions) -> None:  # noqa: F811
    source = sessions()
    try:
        dataset_id, take = save_dataset(source)
        _directory, bundle, _relative = dataset_bundle(dataset_id)
        recording_file = next(bundle.glob("*.sqlite3"))
        media = DatasetMediaSession()
        training_datasets.load(dataset_id, session=media)
        media.delete_recording(take["recordingId"])
        assert media._readonly_recordings == {}
        with pytest.raises(ValueError, match="找不到"):
            media._recording_path(take["recordingId"])
        assert recording_file.is_file()
        media.close()
        assert recording_file.is_file()
    finally:
        source.stop()


def test_unchanged_save_reuses_existing_bundle(sessions) -> None:  # noqa: F811
    source = sessions()
    try:
        dataset_id, _take = save_dataset(source)
        directory, bundle, relative = dataset_bundle(dataset_id)
        dirs_before = bundle_files(directory)
        files_before = sorted(path.name for path in bundle.iterdir())

        media = DatasetMediaSession()
        loaded = training_datasets.load(dataset_id, session=media)
        training_datasets.save(dataset_id, EMPTY, recordings=loaded["recordings"], session=media)
        assert json.loads((directory / "dataset.json").read_text())["recordingBundle"] == relative
        assert bundle_files(directory) == dirs_before  # 没有新增 159MB bundle
        assert sorted(path.name for path in bundle.iterdir()) == files_before
        media.close()
    finally:
        source.stop()


def test_changed_recording_save_writes_new_bundle(sessions) -> None:  # noqa: F811
    source = sessions()
    try:
        dataset_id, take = save_dataset(source)
        directory, bundle, first = dataset_bundle(dataset_id)
        manifest = directory / "dataset.json"
        media = DatasetMediaSession()
        loaded = training_datasets.load(dataset_id, session=media)
        rid = take["recordingId"]
        media.drop_recording_frames(rid, [7])
        updated = [{**loaded["recordings"][0], "indices": [2, 11]}]
        training_datasets.save(dataset_id, EMPTY, recordings=updated, session=media)
        second = json.loads(manifest.read_bytes())["recordingBundle"]
        assert second != first
        assert (directory / first / "manifest.json").is_file()
        assert (directory / second / "manifest.json").is_file()
        restored = training_datasets.load(dataset_id, session=DatasetMediaSession())["recordings"][0]
        assert restored["indices"] == [2, 11]
        assert restored["recordingId"] == rid
        assert bundle.is_dir()
        media.close()
    finally:
        source.stop()


def test_gc_removes_only_unreferenced_and_keeps_active_mounts(sessions, tmp_path) -> None:  # noqa: F811
    source = sessions()
    try:
        dataset_id, _take = save_dataset(source)
        directory, first_bundle, first_relative = dataset_bundle(dataset_id)

        # 通过 COW + save 产生第二个 bundle。
        media = DatasetMediaSession()
        loaded = training_datasets.load(dataset_id, session=media)
        media.drop_recording_frames(loaded["recordings"][0]["recordingId"], [7])
        training_datasets.save(
            dataset_id, EMPTY, recordings=[{**loaded["recordings"][0], "indices": [2, 11]}], session=media,
        )
        _directory, current_bundle, current_relative = dataset_bundle(dataset_id)
        assert current_relative != first_relative
        assert first_bundle.is_dir()

        # 活跃会话仍挂载着旧 bundle：必须保留。
        old_mount = DatasetMediaSession()
        old_mount.attach_annotation_bundle(str(first_bundle.resolve()))
        aged = time.time() - 3600
        os.utime(first_bundle, (aged, aged))
        removed = training_dataset_recordings.collect_unreferenced_bundles(
            directory, keep=current_relative, media_sessions=[old_mount], grace_seconds=0.0,
        )
        assert removed == []
        assert first_bundle.is_dir()

        old_mount.close()
        removed = training_dataset_recordings.collect_unreferenced_bundles(
            directory, keep=current_relative, media_sessions=[], grace_seconds=0.0,
        )
        assert f"recordings/{first_bundle.name}" in removed
        assert not first_bundle.exists()
        assert current_bundle.is_dir()

        # 新鲜 bundle 即使在 grace 期外也受保护；沙盒目录外的旧目录不碰。
        outside = directory / "recordings" / "not-a-bundle"
        outside.mkdir()
        os.utime(outside, (aged, aged))
        removed = training_dataset_recordings.collect_unreferenced_bundles(
            directory, keep=None, media_sessions=[], grace_seconds=3600.0,
        )
        assert removed == []
        assert outside.is_dir()
        assert current_bundle.is_dir()
        media.close()
    finally:
        source.stop()


def test_rpc_load_runs_bundle_gc(sessions, monkeypatch) -> None:  # noqa: F811
    from gamepilot.rpc import recording as recording_rpc

    manager = LocalManager(lambda *_: None)
    source = sessions()
    manager.sessions["real"] = source
    server = Server()
    rpc_datasets.register(server, manager)
    recording_rpc.register(server, manager)
    methods = server.methods
    try:
        take = record(source, "rpc-gc")
        dataset_id = methods["training.dataset.create"]({"name": "rpc-gc"})["id"]
        methods["training.dataset.save"]({"id": dataset_id, "deviceId": "real",
                                          "annotationSnapshot": EMPTY, "recordings": [take]})
        _directory, first_bundle, first_relative = dataset_bundle(dataset_id)
        loaded = methods["training.dataset.load"]({"id": dataset_id})
        token = loaded["mediaSessionId"]
        identity = loaded["recordings"][0]["recordingId"]
        # COW 删除一帧后再保存 → 产生第二个 bundle，第一个变成未引用。
        methods["recording.dropFrames"]({"deviceId": token, "recordingId": identity, "indices": [7]})
        methods["training.dataset.save"]({
            "id": dataset_id, "deviceId": token, "annotationSnapshot": EMPTY,
            "recordings": [{**loaded["recordings"][0], "indices": [2, 11]}],
        })
        _directory, current_bundle, current_relative = dataset_bundle(dataset_id)
        assert current_relative != first_relative
        assert first_bundle.is_dir()
        aged = time.time() - 3600
        os.utime(first_bundle, (aged, aged))
        monkeypatch.setattr(training_dataset_recordings, "_GC_GRACE_SECONDS", 0.0)
        methods["training.dataset.load"]({"id": dataset_id})
        assert not first_bundle.exists()
        assert current_bundle.is_dir()
        manager.close_media_session(token)
    finally:
        manager.sessions.clear()
        source.stop()


def test_adopt_hardlinks_then_cow_keeps_physical_source(sessions) -> None:  # noqa: F811
    manager = OfflineManager(lambda *_: None)
    source = sessions()
    manager.sessions["real"] = source
    try:
        take = record(source, "live")
        rid = take["recordingId"]
        media = manager.create_media_session()
        resolved = manager.resolve_recording_session(media.media_session_id, rid)
        assert resolved is media
        source_path = Path(source._recording_path(rid))
        media_path = Path(media._recording_path(rid))
        assert media_path != source_path
        hardlinked = os.stat(media_path).st_ino == os.stat(source_path).st_ino
        assert hardlinked or media_path.read_bytes() == source_path.read_bytes()

        media.drop_recording_frames(rid, [7])
        assert source.recording_meta(rid)["indices"] == [2, 7, 11]
        assert media.recording_meta(rid)["indices"] == [2, 11]
        if hardlinked:
            assert os.stat(media_path).st_ino != os.stat(source_path).st_ino

        manager.close_media_session(media.media_session_id)
        assert source_path.is_file()
    finally:
        manager.sessions.clear()
        source.stop()
