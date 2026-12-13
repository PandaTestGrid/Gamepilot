"""Original native-pixel region RPC: bounds, detail, revision and read-only IO."""
import base64
from types import SimpleNamespace

import cv2
import numpy as np
import pytest

from gamepilot.nav import store, walkability
from gamepilot.rpc import nav_walkability


@pytest.fixture
def region_rpc():
    class Server:
        def __init__(self):
            self.methods = {}

        def method(self, name):
            def register(handler):
                self.methods[name] = handler
                return handler
            return register

    server = Server()
    nav_walkability.register(server)
    return server.methods["nav.walkability.region"]


@pytest.fixture
def native_map(tmp_path, monkeypatch):
    monkeypatch.setenv("GAMEPILOT_CONFIG_DIR", str(tmp_path))
    # High-frequency source detail that would disappear in an overview first.
    y, x = np.indices((240, 2400))
    image = np.stack((x % 256, y % 256, (x % 2) * 255), axis=2).astype(np.uint8)
    navmap = store.create_from_image("native", image)
    store.save_patch(navmap.id, {"processing": {"brightness": -100}, "waypoints": [{"x": 2, "y": 3}]})
    return navmap.id, image


def decode(result):
    assert result["image"].startswith("data:image/png;base64,")
    return cv2.imdecode(np.frombuffer(base64.b64decode(result["image"].split(",", 1)[1]), np.uint8), cv2.IMREAD_COLOR)


def test_native_crop_preserves_original_detail_and_files(region_rpc, native_map):
    map_id, source = native_map
    directory = store.map_directory(map_id)
    before = {path.name: path.read_bytes() for path in directory.iterdir() if path.is_file()}
    region = {"x": 1781, "y": 31, "width": 123, "height": 91}
    result = region_rpc({"id": map_id, "region": region})
    assert set(result) == {"mapId", "image", "width", "height", "region", "maskRevision"}
    assert result["mapId"] == map_id
    assert result["maskRevision"] == 0
    assert result["region"] == region
    assert (result["width"], result["height"]) == (123, 91)
    np.testing.assert_array_equal(decode(result), source[31:122, 1781:1904])
    assert {path.name: path.read_bytes() for path in directory.iterdir() if path.is_file()} == before


def test_crop_before_resize_and_no_source_array_mutation(region_rpc, native_map, monkeypatch):
    map_id, source = native_map
    source.setflags(write=False)
    navmap, _ = store.load_map(map_id)
    metadata = navmap.to_dict()
    monkeypatch.setattr(store, "load_map", lambda _: (navmap, source))
    region = {"x": 1001, "y": 20, "width": 400, "height": 200}
    result = region_rpc({"id": map_id, "region": region, "maxSide": 128})
    assert result["region"] == region
    assert (result["width"], result["height"]) == (128, 64)
    expected = cv2.resize(source[20:220, 1001:1401], (128, 64), interpolation=cv2.INTER_AREA)
    np.testing.assert_array_equal(decode(result), expected)
    assert navmap.to_dict() == metadata


def test_whole_map_default_and_max_side_limits(region_rpc, native_map):
    map_id, source = native_map
    result = region_rpc({"id": map_id})
    assert result["region"] == {"x": 0, "y": 0, "width": 2400, "height": 240}
    assert (result["width"], result["height"]) == (1600, 160)
    np.testing.assert_array_equal(decode(result), cv2.resize(source, (1600, 160), interpolation=cv2.INTER_AREA))
    result = region_rpc({"id": map_id, "maxSide": 128})
    assert (result["width"], result["height"]) == (128, 13)


def test_saved_revision_not_preview_and_mask_does_not_color_original(region_rpc, native_map):
    map_id, source = native_map
    region = {"x": 2, "y": 3, "width": 10, "height": 10}
    operation = {"kind": "rect", **region, "state": 1}
    walkability.update(map_id, 0, [operation])
    assert region_rpc({"id": map_id, "region": region})["maskRevision"] == 0
    walkability.update(map_id, 0, [operation], save=True)
    directory = store.map_directory(map_id)
    before = {path.name: path.read_bytes() for path in directory.iterdir() if path.is_file()}
    result = region_rpc({"id": map_id, "region": region})
    assert result["maskRevision"] == 1
    np.testing.assert_array_equal(decode(result), source[3:13, 2:12])
    assert {path.name: path.read_bytes() for path in directory.iterdir() if path.is_file()} == before


@pytest.mark.parametrize("value", [None, True, False, "128", 127, 1601, 128.5, float("nan"), float("inf"), -1])
def test_invalid_max_side(region_rpc, native_map, value):
    with pytest.raises(ValueError, match="maxSide"):
        region_rpc({"id": native_map[0], "maxSide": value})


@pytest.mark.parametrize("value", [None, [], "crop", {}, {"x": 0, "y": 0, "width": 1}])
def test_invalid_region_shape(region_rpc, native_map, value):
    with pytest.raises(ValueError):
        region_rpc({"id": native_map[0], "region": value})


@pytest.mark.parametrize("field,value", [
    ("x", -1), ("y", -1), ("x", 2400), ("y", 240),
    ("width", 0), ("height", 0), ("width", 2400), ("height", 240),
    ("x", True), ("y", "1"), ("width", 1.5), ("height", None),
    ("x", float("nan")), ("height", float("inf")),
])
def test_integer_in_bounds_required(region_rpc, native_map, field, value):
    region = {"x": 1, "y": 1, "width": 10, "height": 10, field: value}
    with pytest.raises(ValueError):
        region_rpc({"id": native_map[0], "region": region})


def test_last_native_pixel_is_valid_and_not_upscaled(region_rpc, native_map):
    map_id, source = native_map
    result = region_rpc({"id": map_id, "region": {"x": 2399, "y": 239, "width": 1, "height": 1}})
    assert (result["width"], result["height"]) == (1, 1)
    np.testing.assert_array_equal(decode(result), source[-1:, -1:])


def test_16m_limit_checked_before_preview_or_mask_load(region_rpc, monkeypatch):
    source = np.broadcast_to(np.uint8(123), (4001, 4000, 3))
    monkeypatch.setattr(store, "load_map", lambda _: (None, source))

    def unexpected(*args, **kwargs):
        pytest.fail("oversized crop reached encoding or mask allocation")

    monkeypatch.setattr(store, "preview_data_url", unexpected)
    monkeypatch.setattr(walkability, "_load", unexpected)
    for params in ({}, {"region": {"x": 0, "y": 0, "width": 4000, "height": 4001}}):
        with pytest.raises(ValueError, match="分区"):
            region_rpc({"id": "test", **params})


def test_exact_16m_crop_and_bounded_crop_on_large_map(region_rpc, monkeypatch):
    source = np.broadcast_to(np.uint8(123), (4001, 4000, 3))
    monkeypatch.setattr(store, "load_map", lambda _: (None, source))
    monkeypatch.setattr(walkability, "_load", lambda *_: SimpleNamespace(revision=7))
    seen = []

    def preview(crop, max_side):
        seen.append(crop.shape)
        assert np.shares_memory(crop, source)
        return "data:image/png;base64,test", 1600, 1600

    monkeypatch.setattr(store, "preview_data_url", preview)
    for side in (4000, 100):
        region = {"x": 0, "y": 1, "width": side, "height": side}
        result = region_rpc({"id": "test", "region": region})
        assert result["region"] == region and result["maskRevision"] == 7
    assert seen == [(4000, 4000, 3), (100, 100, 3)]


@pytest.mark.parametrize("params", [{}, {"id": ""}, {"id": True}, {"id": "../escape"}, {"id": "missing-map"}])
def test_missing_or_invalid_map_rejected(region_rpc, tmp_path, monkeypatch, params):
    monkeypatch.setenv("GAMEPILOT_CONFIG_DIR", str(tmp_path))
    with pytest.raises(ValueError):
        region_rpc(params)


def test_corrupt_mask_fails_closed(region_rpc, native_map):
    map_id, _ = native_map
    (store.map_directory(map_id) / walkability.MASK_NAME).write_bytes(b"broken")
    with pytest.raises(ValueError, match="损坏"):
        region_rpc({"id": map_id})
