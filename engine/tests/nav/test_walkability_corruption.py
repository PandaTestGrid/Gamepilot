"""Saved revisions must remain exact interoperable CAS integers."""
import numpy as np
import pytest

from gamepilot.nav import store, walkability


@pytest.mark.parametrize("revision", [np.array(1.5), np.array(True), np.array("1"), np.array(float("nan")), np.array(float("inf")), np.array(2**53), np.array([1]), np.array([1, 2])])
def test_rejects_invalid_persisted_revision(tmp_path, monkeypatch, revision):
    monkeypatch.setenv("GAMEPILOT_CONFIG_DIR", str(tmp_path))
    image = np.full((8, 8, 3), 200, np.uint8)
    map_id = store.create_from_image("revision", image).id
    np.savez_compressed(store.map_directory(map_id) / walkability.MASK_NAME,
                        mask=np.full((8, 8), 2, np.uint8), locks=np.zeros((8, 8), bool), revision=revision)
    with pytest.raises(ValueError, match="损坏"):
        walkability.load(map_id, required=True)


@pytest.mark.parametrize("dtype", [np.int32, np.int64, np.uint64])
def test_valid_scalar_integer_revision_remains_compatible(tmp_path, monkeypatch, dtype):
    monkeypatch.setenv("GAMEPILOT_CONFIG_DIR", str(tmp_path))
    map_id = store.create_from_image("valid-revision", np.full((8, 8, 3), 200, np.uint8)).id
    np.savez_compressed(store.map_directory(map_id) / walkability.MASK_NAME,
                        mask=np.full((8, 8), 2, np.uint8), locks=np.zeros((8, 8), bool), revision=np.array(1, dtype))
    assert walkability.load(map_id, required=True).revision == 1
    assert walkability.update(map_id, 1, save=True).revision == 2


def test_revision_overflow_rejects_save_without_mutating_file(tmp_path, monkeypatch):
    monkeypatch.setenv("GAMEPILOT_CONFIG_DIR", str(tmp_path))
    map_id = store.create_from_image("revision-limit", np.full((8, 8, 3), 200, np.uint8)).id
    path = store.map_directory(map_id) / walkability.MASK_NAME
    np.savez_compressed(path, mask=np.full((8, 8), 2, np.uint8), locks=np.zeros((8, 8), bool), revision=np.array(2**53-1, np.int64))
    original = path.read_bytes()
    with pytest.raises(ValueError, match="上限"):
        walkability.update(map_id, 2**53-1, save=True)
    assert path.read_bytes() == original
