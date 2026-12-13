"""Autosaves reuse only verified, session-owned immutable recording snapshots."""

from __future__ import annotations

import json
import os
import sqlite3
from pathlib import Path

import numpy as np
import pytest

from gamepilot.core import annotation_projects
from gamepilot.core.frame import Frame
from gamepilot.core.training import training_dataset_recordings, training_datasets
from gamepilot.devices.synthetic_test import SyntheticController
from gamepilot.project import Project
from gamepilot.session import DeviceSession


@pytest.fixture
def session(tmp_path):
    controller = SyntheticController()
    controller.connect()
    instance = DeviceSession(
        "synthetic:performance", controller,
        Project(root=str(tmp_path / "flow")).ensure(), lambda *_: None,
    )
    yield instance
    instance.stop()


def record(session, label):
    recording_id = session.start_recording()["recordingId"]
    for index in (2, 7, 11):
        session._record_frame(Frame(image=np.full((12, 16, 3), index, np.uint8), size=(16, 12), index=index))
    session.stop_recording(recording_id)
    return {"id": label, "recordingId": recording_id, "label": label,
            "indices": [2, 7, 11], "createdAt": 12345}


def save(dataset_id, takes, session):
    training_datasets.save(dataset_id, {"images": [], "annotations": []}, recordings=takes, session=session)
    root = training_datasets._directory(dataset_id)
    return root, json.loads((root / "dataset.json").read_bytes())


def spy_backup(monkeypatch):
    calls = []
    original = annotation_projects._backup

    def backup(source, destination):
        calls.append(source)
        original(source, destination)

    monkeypatch.setattr(annotation_projects, "_backup", backup)
    return calls


def test_unchanged_annotation_saves_do_not_backup_scan_or_copy(session, monkeypatch):
    takes = [record(session, "one"), record(session, "two")]
    dataset_id = training_datasets.create("fast autosave")["id"]
    calls = spy_backup(monkeypatch)
    root, first = save(dataset_id, takes, session)
    assert len(calls) == 2

    def unexpected(*_args, **_kwargs):
        pytest.fail("unchanged save must not read or copy SQLite contents")

    with monkeypatch.context() as patch:
        patch.setattr(annotation_projects, "_validate_recording", unexpected)
        patch.setattr(sqlite3, "connect", unexpected)
        patch.setattr(os, "link", unexpected)
        # Metadata changes do not change any recording bytes.
        takes[0]["label"] = "renamed"
        takes[0]["indices"] = [7]
        _, second = save(dataset_id, takes, session)
    assert len(calls) == 2
    assert second["recordingBundle"] == first["recordingBundle"]
    assert second["recordings"][0]["label"] == "renamed"
    assert len(list((root / "recordings").iterdir())) == 1


def test_deletion_backs_up_only_changed_recording_and_preserves_old_bundle(session, monkeypatch):
    takes = [record(session, "one"), record(session, "two")]
    dataset_id = training_datasets.create("partial reuse")["id"]
    calls = spy_backup(monkeypatch)
    root, first = save(dataset_id, takes, session)
    old_bundle = root / first["recordingBundle"]
    old_bytes = {path.name: path.read_bytes() for path in old_bundle.iterdir()}
    session.drop_recording_frames(takes[0]["recordingId"], [7])
    # Deliberately leave metadata unchanged: signatures, not indices, invalidate.
    _, second = save(dataset_id, takes, session)
    assert len(calls) == 3
    assert calls[-1] == Path(session._recording_path(takes[0]["recordingId"])).resolve()
    assert first["recordingBundle"] != second["recordingBundle"]
    assert old_bytes == {path.name: path.read_bytes() for path in old_bundle.iterdir()}
    restored = training_datasets.load(dataset_id, session=session)["recordings"]
    assert session.recording_meta(restored[0]["recordingId"])["indices"] == [2, 11]
    assert session.recording_meta(restored[1]["recordingId"])["indices"] == [2, 7, 11]


@pytest.mark.parametrize("failure", ["backup", "commit"])
def test_failed_incremental_save_keeps_previous_manifest(session, monkeypatch, failure):
    takes = [record(session, "one"), record(session, "two")]
    dataset_id = training_datasets.create("atomic reuse")["id"]
    root, first = save(dataset_id, takes, session)
    before = (root / "dataset.json").read_bytes()
    session.drop_recording_frames(takes[1]["recordingId"], [7])

    def fail(*_args, **_kwargs):
        raise OSError("injected failure")

    with monkeypatch.context() as patch:
        if failure == "backup":
            patch.setattr(annotation_projects, "_backup", fail)
        else:
            patch.setattr(training_datasets, "_commit", fail)
        with pytest.raises(OSError, match="injected"):
            save(dataset_id, takes, session)
    assert (root / "dataset.json").read_bytes() == before
    restored = training_datasets.load(dataset_id, session=session)["recordings"]
    assert session.recording_meta(restored[1]["recordingId"])["indices"] == [2, 7, 11]
    _, retried = save(dataset_id, takes, session)
    assert retried["recordingBundle"] != first["recordingBundle"]


def test_missing_source_and_active_recording_cannot_use_cached_bundle(session):
    take = record(session, "one")
    dataset_id = training_datasets.create("ownership")["id"]
    root, _ = save(dataset_id, [take], session)
    before = (root / "dataset.json").read_bytes()
    session._recording_id = take["recordingId"]
    try:
        with pytest.raises(RuntimeError, match="录制中"):
            save(dataset_id, [take], session)
    finally:
        session._recording_id = None
    session.delete_recording(take["recordingId"])
    with pytest.raises(ValueError, match="找不到"):
        save(dataset_id, [take], session)
    assert (root / "dataset.json").read_bytes() == before


def test_cache_is_not_reconstructed_from_dataset_metadata(session, monkeypatch):
    takes = [record(session, "one")]
    dataset_id = training_datasets.create("cold cache")["id"]
    _, first = save(dataset_id, takes, session)
    training_dataset_recordings._CACHE.pop(session)
    calls = spy_backup(monkeypatch)
    _, second = save(dataset_id, takes, session)
    assert len(calls) == 1
    assert first["recordingBundle"] != second["recordingBundle"]


def test_partial_reuse_copies_if_hardlinks_unavailable(session, monkeypatch):
    takes = [record(session, "one"), record(session, "two")]
    dataset_id = training_datasets.create("copy fallback")["id"]
    save(dataset_id, takes, session)
    session.drop_recording_frames(takes[1]["recordingId"], [7])
    calls = spy_backup(monkeypatch)

    def no_link(*_args):
        raise OSError("hardlinks unavailable")

    monkeypatch.setattr(os, "link", no_link)
    save(dataset_id, takes, session)
    assert len(calls) == 1
    restored = training_datasets.load(dataset_id, session=session)["recordings"]
    assert session.recording_meta(restored[0]["recordingId"])["indices"] == [2, 7, 11]
    assert session.recording_meta(restored[1]["recordingId"])["indices"] == [2, 11]


def test_modified_published_snapshot_is_not_reused(session, monkeypatch):
    takes = [record(session, "one")]
    dataset_id = training_datasets.create("snapshot verification")["id"]
    root, first = save(dataset_id, takes, session)
    bundle = root / first["recordingBundle"]
    manifest = json.loads((bundle / "manifest.json").read_bytes())
    published = bundle / manifest["recordings"][takes[0]["recordingId"]]
    published.write_bytes(b"not a database")
    calls = spy_backup(monkeypatch)
    _, second = save(dataset_id, takes, session)
    assert len(calls) == 1
    assert second["recordingBundle"] != first["recordingBundle"]
