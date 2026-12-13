import numpy as np
import pytest
from PIL import Image

from gamepilot.nav import store
from gamepilot.rpc import nav_image

from .test_rpc_nav import FakeServer


def test_image_rpc_has_no_draft_load_or_autosave():
    server = FakeServer()
    nav_image.register(server)
    assert set(server.methods) == {
        "nav.image.render", "nav.image.export", "nav.image.ocr",
        "nav.image.ocr.status", "nav.image.ocr.cancel",
    }


def test_legacy_draft_is_ignored_without_touching_map_files(tmp_path, monkeypatch):
    monkeypatch.setenv("GAMEPILOT_CONFIG_DIR", str(tmp_path))
    image = np.full((16, 20, 3), 71, np.uint8)
    original = store.create_from_image("原图", image)
    directory = store.map_directory(original.id)
    # Old sidecars, including damaged ones, must not block map operations.
    sidecar = directory / "image-edits.json"
    sidecar.write_text("{broken legacy draft", encoding="utf-8")
    before = {name: (directory / name).read_bytes()
              for name in (store.IMAGE_NAME, store.META_NAME, "image-edits.json")}
    server = FakeServer()
    nav_image.register(server)
    preview = server.methods["nav.image.render"]({"id": original.id})
    assert (preview["width"], preview["height"]) == (20, 16)
    assert np.array_equal(store.load_map(original.id)[1], image)
    assert {name: (directory / name).read_bytes() for name in before} == before


@pytest.mark.parametrize("method", ["nav.image.render", "nav.image.export", "nav.image.ocr"])
@pytest.mark.parametrize("key", ["brightness", "contrast", "grayscale", "threshold"])
def test_retired_image_properties_rejected_by_pixel_endpoints(tmp_path, monkeypatch, method, key):
    monkeypatch.setenv("GAMEPILOT_CONFIG_DIR", str(tmp_path))
    original = store.create_from_image("原图", np.zeros((8, 10, 3), np.uint8))
    server = FakeServer()
    nav_image.register(server)
    with pytest.raises(ValueError, match="未知的图片编辑参数"):
        server.methods[method]({"id": original.id, "edits": {key: 0}})


def test_export_source_untouched_without_copy_endpoint(tmp_path, monkeypatch):
    monkeypatch.setenv("GAMEPILOT_CONFIG_DIR", str(tmp_path))
    image = np.arange(8 * 10 * 3, dtype=np.uint8).reshape(8, 10, 3)
    original = store.create_from_image("原图", image)
    store.save_patch(original.id, {"minimapRoi": [0, 0, .5, .5], "waypoints": [{"id": "wp-1", "name": "a", "x": 2, "y": 2}], "processing": {"invert": True}})
    before = (store.map_directory(original.id) / store.META_NAME).read_bytes()
    server = FakeServer()
    nav_image.register(server)
    assert "nav.image.saveCopy" not in server.methods
    rotated = server.methods["nav.image.render"]({"id": original.id, "edits": {"rotate": 90}})
    assert rotated["width"] == 8 and rotated["height"] == 10
    assert (store.map_directory(original.id) / store.META_NAME).read_bytes() == before
    assert np.array_equal(store.load_map(original.id)[1], image)
    rendered = server.methods["nav.image.render"]({"id": original.id})
    assert rendered["width"] == 10 and rendered["height"] == 8
    path = tmp_path / "输出.png"
    exported = server.methods["nav.image.export"]({
        "id": original.id, "edits": {"crop": [1, 2, 5, 4], "flipX": True, "rotate": 90},
        "path": str(path), "format": "png",
    })
    assert (exported["width"], exported["height"]) == (4, 5)
    with Image.open(path) as downloaded:
        expected = np.rot90(image[2:6, 1:6][:, ::-1], -1)
        assert np.array_equal(np.asarray(downloaded), expected[:, :, ::-1])
    assert (store.map_directory(original.id) / store.META_NAME).read_bytes() == before
    assert np.array_equal(store.load_map(original.id)[1], image)
    with pytest.raises(ValueError):
        server.methods["nav.image.export"]({"id": original.id, "path": str(path), "format": "png", "overwrite": "yes"})
