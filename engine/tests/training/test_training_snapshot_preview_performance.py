"""Inline preview cost scales with images, not annotations; training bytes stay intact."""

import base64
import copy
import tempfile
import time

import cv2
import numpy as np
import pytest

from gamepilot.core.training import (
    training_dataset,
    training_snapshot,
    training_snapshot_images,
    training_snapshot_preview,
)


def snapshot():
    rng = np.random.default_rng(917)
    images = []
    for _ in range(3):
        ok, encoded = cv2.imencode(".png", rng.integers(0, 256, (720, 1280, 3), dtype=np.uint8))
        assert ok
        images.append("data:image/png;base64," + base64.b64encode(encoded).decode())
    return {"images": images, "annotations": [
        {"imageId": index % 3, "label": f"class-{index % 109:03}",
         "rect": [0.1, 0.1, 0.2, 0.2], "width": 1280, "height": 720}
        for index in range(170)
    ]}


def test_preview_decodes_once_per_image_without_materialization(monkeypatch):
    raw = snapshot()
    original = copy.deepcopy(raw)
    training_snapshot_images._CACHE.clear()
    calls = []
    decode = cv2.imdecode

    def spy(*args, **kwargs):
        calls.append(1)
        return decode(*args, **kwargs)

    monkeypatch.setattr(cv2, "imdecode", spy)
    parsed = training_snapshot.parse(raw)
    result = training_snapshot_preview.preview(parsed)
    assert len(calls) == 3
    assert result["totalImages"] == 3
    assert result["totalBoxes"] == 170
    assert len(result["classes"]) == 109
    assert len(result["samples"]) == 3
    for sample in result["samples"]:
        assert (sample["width"], sample["height"]) == (1280, 720)
        image = decode(np.frombuffer(base64.b64decode(sample["image"].partition(",")[2]), np.uint8), cv2.IMREAD_COLOR)
        assert max(image.shape[:2]) <= 480
        assert all(box["rect"] == [0.1, 0.1, 0.2, 0.2] for box in sample["boxList"])
    # Class selection still validates metadata, but does not decode/reencode images.
    training_snapshot_preview.preview(training_snapshot.parse(raw), classes=["class-000"])
    assert len(calls) == 3
    assert raw == original
    raw["annotations"][0]["width"] = 1
    with pytest.raises(ValueError, match="尺寸"):
        training_snapshot.parse(raw)


def test_cache_is_content_keyed_and_bounded(monkeypatch):
    raw = snapshot()
    training_snapshot_images._CACHE.clear()
    monkeypatch.setattr(training_snapshot_images, "_MAX_ENTRIES", 2)
    for image in raw["images"]:
        training_snapshot_images.inspect(image)
    assert len(training_snapshot_images._CACHE) == 2
    # A new byte payload must be decoded/validated even with identical metadata.
    raw["images"][0] = "data:image/png;base64,YQ=="
    with pytest.raises(ValueError, match="无法解码"):
        training_snapshot.parse(raw)
    assert len(training_snapshot_images._CACHE) == 2
    monkeypatch.setattr(training_snapshot_images, "_MAX_BYTES", 1)
    training_snapshot_images.inspect(raw["images"][1])
    training_snapshot_images.inspect(raw["images"][2])
    # Force a cache miss to apply the lowered budget.
    training_snapshot_images._CACHE.clear()
    training_snapshot_images.inspect(raw["images"][1])
    assert not training_snapshot_images._CACHE


def test_in_memory_preview_matches_materialized_diagnostics_and_measures_cost():
    raw = snapshot()
    training_snapshot_images._CACHE.clear()
    started = time.perf_counter()
    parsed = training_snapshot.parse(raw)
    with tempfile.TemporaryDirectory() as root:
        materialized = training_dataset.preview(training_snapshot.materialize(parsed, root))
    baseline = time.perf_counter() - started
    training_snapshot_images._CACHE.clear()
    started = time.perf_counter()
    direct = training_snapshot_preview.preview(training_snapshot.parse(raw))
    optimized = time.perf_counter() - started
    for key in ("classes", "totalImages", "totalBoxes", "warnings", "blockers", "ready", "orphanImages"):
        assert direct[key] == materialized[key]
    assert sorted((item["boxList"] for item in direct["samples"]), key=str) == sorted(
        (item["boxList"] for item in materialized["samples"]), key=str
    )
    print(f"170 boxes/109 classes/3 1280x720 images: baseline={baseline:.3f}s direct={optimized:.3f}s")
