"""Named datasets retain full takes across restarts and import private copies."""

from __future__ import annotations

import base64
import json
from pathlib import Path
from typing import Any

import cv2
import numpy as np
import pytest

from gamepilot.core import annotation_projects
from gamepilot.core.frame import Frame
from gamepilot.core.training import training_datasets
from gamepilot.devices.synthetic_test import SyntheticController
from gamepilot.project import Project
from gamepilot.rpc import training_datasets as rpc_datasets
from gamepilot.session import DeviceSession


@pytest.fixture
def sessions(tmp_path: Path):
    instances = []

    def make() -> DeviceSession:
        controller = SyntheticController()
        controller.connect()
        instance = DeviceSession(
            f"synthetic:dataset-{len(instances)}", controller,
            Project(root=str(tmp_path / f"flow-{len(instances)}")).ensure(), lambda *_: None,
        )
        instances.append(instance)
        return instance

    yield make
    for instance in instances:
        instance.stop()


def record(session: DeviceSession, label: str) -> dict[str, Any]:
    recording_id = session.start_recording()["recordingId"]
    for index in (2, 7, 11):
        session._record_frame(Frame(image=np.full((12, 16, 3), index, dtype=np.uint8), size=(16, 12), index=index))
    session.stop_recording(recording_id)
    return {"id": label, "recordingId": recording_id, "label": label,
            "indices": [2, 7, 11], "createdAt": 12345, "fps": 12}


def snapshot() -> dict[str, Any]:
    ok, image = cv2.imencode(".png", np.full((12, 16, 3), 127, np.uint8))
    assert ok
    return {"images": ["data:image/png;base64," + base64.b64encode(image).decode("ascii")],
            "annotations": [{"imageId": 0, "label": "one", "rect": [0, 0, 0.5, 0.5], "width": 16, "height": 12}]}


def directory(dataset_id: str) -> Path:
    return training_datasets._directory(dataset_id)


def test_restart_restores_all_takes_and_sources_to_private_copies(sessions) -> None:
    original = sessions()
    takes = [record(original, "annotated"), record(original, "unannotated")]
    dataset_id = training_datasets.create("video")["id"]
    raw = snapshot()
    sources = [{"recordingId": takes[0]["recordingId"], "frameIndex": 7}]
    saved = training_datasets.save(dataset_id, raw, image_sources=sources, recordings=takes, session=original)
    assert saved["recordingsSaved"] is True
    assert saved["recordingCount"] == len(takes)
    manifest = directory(dataset_id) / "dataset.json"
    before = manifest.read_bytes()
    document = json.loads(before)
    bundle = directory(dataset_id) / document["recordingBundle"]
    durable = {path: path.read_bytes() for path in bundle.iterdir()}
    original.stop()

    reopened = sessions()
    loaded = training_datasets.load(dataset_id, session=reopened)
    restored = loaded["recordings"]
    assert len(restored) == 2
    for old, new in zip(takes, restored, strict=True):
        assert new["recordingId"] != old["recordingId"]
        assert {**new, "recordingId": old["recordingId"]} == old
        assert reopened.recording_meta(new["recordingId"])["indices"] == [2, 7, 11]
    assert loaded["annotationSnapshot"]["sources"] == [
        {"recordingId": restored[0]["recordingId"], "frameIndex": 7},
    ]
    reopened.drop_recording_frames(restored[0]["recordingId"], [7])
    reopened.delete_recording(restored[1]["recordingId"])
    again = training_datasets.load(dataset_id, session=reopened)
    assert again["recordings"][0]["recordingId"] != restored[0]["recordingId"]
    for take in again["recordings"]:
        assert reopened.recording_meta(take["recordingId"])["indices"] == [2, 7, 11]
    assert manifest.read_bytes() == before
    assert durable == {path: path.read_bytes() for path in bundle.iterdir()}


def test_repeated_save_uses_new_bundle_and_persists_private_edits(sessions) -> None:
    session = sessions()
    take = record(session, "editable")
    dataset_id = training_datasets.create("revisions")["id"]
    empty = {"images": [], "annotations": []}
    training_datasets.save(dataset_id, empty, recordings=[take], session=session)
    manifest = directory(dataset_id) / "dataset.json"
    first = json.loads(manifest.read_bytes())["recordingBundle"]
    loaded = training_datasets.load(dataset_id, session=session)["recordings"]
    session.drop_recording_frames(loaded[0]["recordingId"], [7])
    loaded[0]["indices"] = [2, 11]
    training_datasets.save(dataset_id, empty, recordings=loaded, session=session)
    second = json.loads(manifest.read_bytes())["recordingBundle"]
    assert first != second
    assert (directory(dataset_id) / first / "manifest.json").is_file()
    restored = training_datasets.load(dataset_id, session=session)["recordings"][0]
    assert restored["indices"] == [2, 11]
    assert session.recording_meta(restored["recordingId"])["indices"] == [2, 11]


def test_legacy_save_preserves_bundle_and_explicit_empty_clears(sessions) -> None:
    session = sessions()
    takes = [record(session, "only video")]
    dataset_id = training_datasets.create("empty annotations")["id"]
    empty = {"images": [], "annotations": []}
    training_datasets.save(dataset_id, empty, recordings=takes, session=session)
    manifest = directory(dataset_id) / "dataset.json"
    bundle = json.loads(manifest.read_bytes())["recordingBundle"]
    legacy_saved = training_datasets.save(dataset_id, empty)
    assert "recordingsSaved" not in legacy_saved
    assert "recordingCount" not in legacy_saved
    assert json.loads(manifest.read_bytes())["recordingBundle"] == bundle
    with pytest.raises(ValueError, match="deviceId"):
        training_datasets.load(dataset_id)
    assert len(training_datasets.load(dataset_id, session=session)["recordings"]) == 1
    cleared = training_datasets.save(dataset_id, empty, recordings=[])
    assert cleared["recordingsSaved"] is True
    assert cleared["recordingCount"] == 0
    assert "recordingBundle" not in json.loads(manifest.read_bytes())
    assert "recordings" not in training_datasets.load(dataset_id)


@pytest.mark.parametrize("failure", ["backup", "manifest"])
def test_failed_save_does_not_publish_new_bundle_or_snapshot(sessions, monkeypatch, failure: str) -> None:
    session = sessions()
    takes = [record(session, "saved")]
    dataset_id = training_datasets.create("atomic")["id"]
    raw = snapshot()
    training_datasets.save(dataset_id, raw, recordings=takes, session=session)
    manifest = directory(dataset_id) / "dataset.json"
    before = manifest.read_bytes()
    session.drop_recording_frames(takes[0]["recordingId"], [7])

    def fail(*_args) -> None:
        raise OSError("injected failure")

    with monkeypatch.context() as patch:
        if failure == "backup":
            patch.setattr(annotation_projects, "_backup", fail)
        else:
            patch.setattr(training_datasets, "_commit", fail)
        with pytest.raises(OSError, match="injected"):
            training_datasets.save(dataset_id, {"images": [], "annotations": []}, recordings=takes, session=session)
    assert manifest.read_bytes() == before
    loaded = training_datasets.load(dataset_id, session=session)
    assert loaded["annotationSnapshot"] == raw
    assert session.recording_meta(loaded["recordings"][0]["recordingId"])["indices"] == [2, 7, 11]


def test_rpc_resolves_optional_device_for_save_and_load(sessions) -> None:
    session = sessions()
    takes = [record(session, "rpc")]
    methods = {}
    from gamepilot.rpc.session import SessionManager

    class Server:
        def method(self, name):
            def register(handler):
                methods[name] = handler
                return handler
            return register

    class Manager(SessionManager):
        def _restore(self):
            pass

    manager = Manager(lambda *_: None)
    manager.sessions["synthetic"] = session
    rpc_datasets.register(Server(), manager)
    dataset_id = methods["training.dataset.create"]({"name": "rpc"})["id"]
    params = {"id": dataset_id, "annotationSnapshot": {"images": [], "annotations": []},
              "recordings": takes, "deviceId": "synthetic"}
    saved = methods["training.dataset.save"](params)
    assert saved["recordingsSaved"] is True
    assert saved["recordingCount"] == len(takes)
    manager.sessions.clear()
    loaded = methods["training.dataset.load"]({"id": dataset_id, "deviceId": "stale:disconnected"})
    assert loaded["recordings"]
    assert loaded["mediaSessionId"].startswith("dataset-media:")
    manager.close_media_session(loaded["mediaSessionId"])


@pytest.mark.parametrize("bad", [None, {}, [{"id": "missing"}], [{
    "id": "take", "recordingId": "a" * 32, "label": "x", "indices": [True], "createdAt": 1,
}]])
def test_invalid_metadata_preserves_previous_manifest(bad) -> None:
    dataset_id = training_datasets.create("invalid")["id"]
    manifest = directory(dataset_id) / "dataset.json"
    before = manifest.read_bytes()
    with pytest.raises(ValueError):
        training_datasets.save(dataset_id, {"images": [], "annotations": []}, recordings=bad)
    assert manifest.read_bytes() == before
