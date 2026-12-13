"""Repeated previews reuse native decoding, but never stale masks or coverage."""
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import Mock

import numpy as np
import pytest

from gamepilot.core.image_codec import write_image_file
from gamepilot.nav import map_coverage, store, walkability, walkability_source


@pytest.fixture
def map_id(tmp_path, monkeypatch):
    monkeypatch.setenv("GAMEPILOT_CONFIG_DIR", str(tmp_path))
    monkeypatch.setattr(walkability_source, "_cached", None)
    return store.create_from_image("cached", np.full((30, 40, 3), 220, np.uint8)).id


def test_concurrent_previews_decode_source_and_coverage_once(map_id, monkeypatch):
    source_load = Mock(wraps=store.load_map)
    coverage_load = Mock(wraps=map_coverage.load)
    monkeypatch.setattr(store, "load_map", source_load)
    monkeypatch.setattr(map_coverage, "load", coverage_load)
    with ThreadPoolExecutor(max_workers=4) as executor:
        results = list(executor.map(lambda _: walkability.update(map_id, 0, candidate={}), range(8)))
    assert source_load.call_count == coverage_load.call_count == 1
    assert all(np.all(result.mask == 2) for result in results)
    results[0].mask[:] = 1
    assert not walkability.load(map_id).mask.any()


def test_cached_source_does_not_cache_saved_mask_or_revision(map_id):
    walkability.update(map_id, 0, candidate={}, save=True)
    with pytest.raises(ValueError, match="版本冲突"):
        walkability.update(map_id, 0)
    snapshot = walkability.load(map_id)
    assert snapshot.revision == 1 and np.all(snapshot.mask == 2)
    (store.map_directory(map_id) / walkability.MASK_NAME).write_bytes(b"broken")
    with pytest.raises(ValueError, match="损坏"):
        walkability.load(map_id)


def test_replaced_source_invalidates_pixels_and_legacy_coverage(map_id):
    assert np.all(walkability.update(map_id, 0, candidate={}).mask == 2)
    write_image_file(store.map_directory(map_id) / store.IMAGE_NAME, np.zeros((20, 25, 3), np.uint8))
    snapshot = walkability.update(map_id, 0, candidate={})
    assert snapshot.mask.shape == (20, 25) and not snapshot.mask.any()


def test_added_replaced_corrupt_and_deleted_coverage_invalidate(map_id):
    walkability.load(map_id)
    directory = store.map_directory(map_id)
    coverage = np.ones((30, 40), bool)
    coverage[:, :10] = False
    map_coverage.save(directory, coverage)
    assert not walkability.update(map_id, 0, candidate={}).mask[:, :10].any()
    map_coverage.save(directory, np.zeros((30, 40), bool))
    assert not walkability.update(map_id, 0, candidate={}).mask.any()
    (directory / map_coverage.COVERAGE_NAME).write_bytes(b"broken")
    with pytest.raises(ValueError, match="损坏"):
        walkability.load(map_id)
    (directory / map_coverage.COVERAGE_NAME).unlink()
    assert np.all(walkability.update(map_id, 0, candidate={}).mask == 2)


def test_metadata_is_fresh_and_missing_source_fails_closed(map_id):
    walkability.load(map_id)
    store.save_patch(map_id, {"processing": {"threshold": 255}})
    with store._LOCK:
        navmap, image, coverage = walkability_source.load(map_id)
    assert navmap.processing.threshold == 255
    assert not image.flags.writeable and not coverage.flags.writeable
    (store.map_directory(map_id) / store.IMAGE_NAME).unlink()
    with pytest.raises(ValueError, match="缺失"):
        walkability.load(map_id)


def test_cache_is_single_entry_and_respects_byte_budget(map_id, monkeypatch):
    source_load = Mock(wraps=store.load_map)
    monkeypatch.setattr(store, "load_map", source_load)
    second = store.create_from_image("other", np.full((10, 10, 3), 220, np.uint8)).id
    for current in (map_id, second, map_id):
        walkability.load(current)
    assert source_load.call_count == 3
    monkeypatch.setattr(walkability_source, "_cached", None)
    monkeypatch.setattr(walkability_source, "MAX_CACHE_BYTES", 1)
    walkability.load(map_id)
    walkability.load(map_id)
    assert source_load.call_count == 5
    assert walkability_source._cached is None
