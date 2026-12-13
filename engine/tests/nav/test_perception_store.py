"""Strict sidecar validation, persistence and optimistic concurrency."""
from __future__ import annotations

import base64
import copy
import json
import multiprocessing
import struct
from concurrent.futures import ThreadPoolExecutor

import cv2
import numpy as np
import pytest

from gamepilot.nav import perception_model as model
from gamepilot.nav import perception_store as profiles
from gamepilot.nav import store


@pytest.fixture
def map_id(monkeypatch, tmp_path):
    monkeypatch.setenv("GAMEPILOT_CONFIG_DIR", str(tmp_path))
    return store.create_from_image("旧地图", np.zeros((32, 32, 3), np.uint8)).id


def annotated(map_id):
    image = np.zeros((32, 48, 3), np.uint8)
    image[8:24, 12:30] = [70, 180, 250]
    ok, data = cv2.imencode(".png", image)
    assert ok
    sample = {"id": "sample-1", "image": model.PNG_PREFIX + base64.b64encode(data).decode(),
              "width": 48, "height": 32, "polygon": [[.1, .1], [.8, .1], [.8, .8], [.1, .8]],
              "center": [.4, .4], "tip": [.7, .4]}
    return {**model.empty_profile(map_id), "activeTargetId": "target-1",
            "targets": [{"id": "target-1", "name": "玩家", "samples": [sample]}]}


def test_legacy_empty_does_not_write_or_migrate(map_id):
    meta = store.map_directory(map_id) / store.META_NAME
    before = meta.read_bytes()
    assert profiles.load_profile(map_id) == model.empty_profile(map_id)
    assert not (meta.parent / profiles.PROFILE_NAME).exists()
    assert meta.read_bytes() == before


def test_roundtrip_revision_and_conflict(map_id):
    saved = profiles.save_profile(map_id, 0, annotated(map_id))
    assert saved["revision"] == 1
    assert profiles.load_profile(map_id) == saved
    with pytest.raises(profiles.RevisionConflictError, match="current revision 1"):
        profiles.save_profile(map_id, 0, annotated(map_id))
    saved["activeTargetId"] = None
    saved["targets"] = []
    assert profiles.save_profile(map_id, 1, saved)["revision"] == 2


@pytest.mark.parametrize("mutate,match", [
    (lambda p: p.update(version=True), "version"),
    (lambda p: p.update(revision=-1), "revision"),
    (lambda p: p.update(mapId="b" * 32), "mapId"),
    (lambda p: p.update(activeTargetId="missing"), "activeTargetId"),
    (lambda p: p.update(roi=[0, 0, 0, 10]), "roi"),
    (lambda p: p["targets"].append(copy.deepcopy(p["targets"][0])), "duplicate"),
    (lambda p: p["targets"][0]["samples"][0].update(width=47), "mismatch"),
    (lambda p: p["targets"][0]["samples"][0].update(tip=[.4, .4]), "direction"),
    (lambda p: p["targets"][0]["samples"][0].update(center=[.99, .99]), "center"),
    (lambda p: p["targets"][0]["samples"][0].update(tip=[float("nan"), 0]), "coordinate"),
    (lambda p: p["targets"][0]["samples"][0].update(polygon=[[0, 0], [1, 1], [0, 1], [1, 0]]), "polygon"),
    (lambda p: p["targets"][0]["samples"][0].update(polygon=[[0, 0], [1, 0], [1, 0]]), "polygon"),
    (lambda p: p["targets"][0]["samples"][0].update(image="data:image/png;base64,AAAA"), "PNG"),
])
def test_bad_profiles_do_not_write(map_id, mutate, match):
    profile = annotated(map_id)
    mutate(profile)
    with pytest.raises(ValueError, match=match):
        profiles.save_profile(map_id, 0, profile)
    assert profiles.load_profile(map_id)["revision"] == 0


def test_limits(map_id, monkeypatch):
    profile = annotated(map_id)
    monkeypatch.setattr(model, "MAX_TOTAL_SAMPLE_PIXELS", 10)
    with pytest.raises(ValueError, match="aggregate budget"):
        model.validate_profile(profile, map_id)
    with pytest.raises(ValueError, match="pixel budget"):
        model.image_dimensions(2048, 2048)
    with pytest.raises(ValueError, match="expectedRevision"):
        profiles.save_profile(map_id, True, profile)


def test_atomic_failure_preserves_previous(map_id, monkeypatch):
    saved = profiles.save_profile(map_id, 0, annotated(map_id))
    def fail(*args):
        raise OSError("disk full")
    monkeypatch.setattr(profiles.os, "replace", fail)
    with pytest.raises(OSError, match="disk full"):
        profiles.save_profile(map_id, 1, saved)
    assert profiles.load_profile(map_id) == saved
    assert not list(store.map_directory(map_id).glob("*.tmp"))


def test_concurrent_save_has_one_winner(map_id):
    def save(_):
        try:
            return profiles.save_profile(map_id, 0, annotated(map_id))["revision"]
        except profiles.RevisionConflictError:
            return "conflict"
    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(save, range(2)))
    assert sorted(results, key=str) == [1, "conflict"]


def test_png_checksums_truncation_and_header_budget(map_id):
    raw = annotated(map_id)["targets"][0]["samples"][0]["image"]
    data = bytearray(base64.b64decode(raw[len(model.PNG_PREFIX):]))
    damaged = bytearray(data)
    damaged[-1] ^= 1
    for invalid in (damaged, data[:-12], data + b"trailing"):
        with pytest.raises(ValueError, match="PNG"):
            model.decode_png(model.PNG_PREFIX + base64.b64encode(invalid).decode())
    data[16:24] = struct.pack(">II", 2048, 2048)
    with pytest.raises(ValueError, match="pixel budget"):
        model.decode_png(model.PNG_PREFIX + base64.b64encode(data).decode())


def test_sample_and_target_count_budgets(map_id):
    profile = annotated(map_id)
    sample = profile["targets"][0]["samples"][0]
    profile["targets"][0]["samples"] = [{**sample, "id": f"sample-{i}"} for i in range(9)]
    with pytest.raises(ValueError, match="count budget"):
        model.validate_profile(profile, map_id)
    profile["targets"] = [{"id": f"target-{i}", "name": "目标", "samples": []} for i in range(33)]
    with pytest.raises(ValueError, match="count budget"):
        model.validate_profile(profile, map_id)


def _process_save(map_id, start, results):
    start.wait(10)
    try:
        profiles.save_profile(map_id, 0, annotated(map_id))
        results.put("saved")
    except profiles.RevisionConflictError:
        results.put("conflict")


def test_multiprocess_cas_single_winner(map_id):
    context = multiprocessing.get_context("spawn")
    start, results = context.Event(), context.Queue()
    processes = [context.Process(target=_process_save, args=(map_id, start, results)) for _ in range(2)]
    for process in processes:
        process.start()
    start.set()
    try:
        outcomes = [results.get(timeout=20) for _ in processes]
        for process in processes:
            process.join(timeout=20)
            assert process.exitcode == 0
        assert sorted(outcomes) == ["conflict", "saved"]
        assert profiles.load_profile(map_id)["revision"] == 1
    finally:
        for process in processes:
            if process.is_alive():
                process.terminate()
                process.join()
        results.close()


@pytest.mark.parametrize("roi", [
    [0, 0, 0, .5], [-.1, 0, .5, .5], [.9, 0, .2, .5],
    [0, 0, float("nan"), .5], [0, 0, float("inf"), .5],
    [True, 0, .5, .5], [0, 0, .01, .5], [0, 0, 2, 2],
])
def test_strict_normalized_roi(map_id, roi):
    profile = model.empty_profile(map_id)
    profile["roi"] = roi
    with pytest.raises(ValueError, match="roi"):
        profiles.save_profile(map_id, 0, profile)


def test_file_lock_timeout_is_clear(map_id, monkeypatch):
    monkeypatch.setattr(profiles, "LOCK_TIMEOUT_SECONDS", .03)
    with profiles._file_lock(map_id), pytest.raises(ValueError, match="save lock timed out"):
        profiles.save_profile(map_id, 0, model.empty_profile(map_id))
    assert profiles.load_profile(map_id)["revision"] == 0


def test_normalized_roi_roundtrip(map_id):
    profile = model.empty_profile(map_id)
    profile["roi"] = [.25, .1, .5, .6]
    saved = profiles.save_profile(map_id, 0, profile)
    assert profiles.load_profile(map_id)["roi"] == saved["roi"] == [.25, .1, .5, .6]


def test_corrupt_existing_is_not_silently_reset(map_id):
    path = store.map_directory(map_id) / profiles.PROFILE_NAME
    path.write_text(json.dumps({"version": 999}), encoding="utf-8")
    with pytest.raises(ValueError, match="profile"):
        profiles.load_profile(map_id)
