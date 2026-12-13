"""Independent persistent masks, protected edits, native routing and fail-closed IO."""
import base64
from concurrent.futures import ThreadPoolExecutor

import cv2
import numpy as np
import pytest

from gamepilot.nav import store, walkability, walkability_route
from gamepilot.rpc import nav


@pytest.fixture
def map_id(tmp_path, monkeypatch):
    monkeypatch.setenv("GAMEPILOT_CONFIG_DIR", str(tmp_path))
    image = np.full((30, 40, 3), 220, np.uint8)
    return store.create_from_image("native", image).id


def rect(state, **extra):
    return {"kind": "rect", "x": 0, "y": 0, "width": 40, "height": 30, "state": state, **extra}


def test_bounded_preview_omits_native_rasters_and_has_binary_states(map_id):
    snapshot = walkability.update(map_id, 0, [rect(2)])
    snapshot.mask[0, 0] = 0
    snapshot.mask[0, 1] = 1
    result = walkability.payload(map_id, snapshot, include_raster=False)
    assert result["mask"] == result["manualLocks"] == ""
    binary = cv2.imdecode(np.frombuffer(base64.b64decode(result["binaryPreview"].split(",")[1]), np.uint8), cv2.IMREAD_GRAYSCALE)
    assert binary[0, :3].tolist() == [127, 0, 255]


def test_unknown_defaults_native_png_and_original_immutable(map_id):
    original = (store.map_directory(map_id)/store.IMAGE_NAME).read_bytes()
    snapshot = walkability.load(map_id)
    assert snapshot.revision == 0 and not snapshot.mask.any()
    preview = walkability.update(map_id, 0, [rect(2)])
    assert preview.mask.min() == 2 and walkability.load(map_id).revision == 0
    result = walkability.update(map_id, 0, [rect(2)], save=True)
    assert result.revision == 1
    payload = walkability.payload(map_id, result)
    image = cv2.imdecode(np.frombuffer(base64.b64decode(payload["mask"].split(",")[1]), np.uint8), cv2.IMREAD_UNCHANGED)
    assert image.shape == (30, 40) and image.min() == 2
    assert (store.map_directory(map_id)/store.IMAGE_NAME).read_bytes() == original
    assert walkability.load(map_id).locks.all()


def test_two_maps_have_independent_persistent_masks(map_id):
    second = store.create_from_image("second", np.full((30, 40, 3), 220, np.uint8)).id
    walkability.update(map_id, 0, [rect(2)], save=True)
    assert walkability.load(second).revision == 0
    walkability.update(second, 0, [rect(1)], save=True)
    assert walkability.load(map_id).mask.min() == 2
    assert walkability.load(second).mask.max() == 1


def test_manual_unknown_and_blocked_protected_from_ai_and_candidate(map_id):
    walkability.update(map_id, 0, [rect(1, width=10), rect(0, x=10, width=10)], save=True)
    result = walkability.update(map_id, 1, [rect(2, source="ai")], candidate={})
    assert np.all(result.mask[:, :10] == 1)
    assert np.all(result.mask[:, 10:20] == 0)
    assert np.all(result.mask[:, 20:] == 2)
    result = walkability.update(map_id, 1, [rect(2)])
    assert np.all(result.mask == 2)  # Manual corrections may replace manual edits.


def test_coverage_holes_never_classified_or_painted(map_id):
    coverage = np.ones((30, 40), bool)
    coverage[10:20, 10:20] = False
    from gamepilot.nav import map_coverage
    map_coverage.save(store.map_directory(map_id), coverage)
    snapshot = walkability.update(map_id, 0, [rect(2)], candidate={}, save=True)
    assert np.all(snapshot.mask[10:20, 10:20] == 0)
    assert snapshot.mask[0, 0] == 2


def test_stroke_polygon_and_region_candidate(map_id):
    operations = [
        {"kind": "stroke", "points": [{"x": 2, "y": 2}, {"x": 8, "y": 2}], "radius": 1, "state": 1},
        {"kind": "polygon", "points": [{"x": 20, "y": 10}, {"x": 25, "y": 10}, {"x": 20, "y": 15}], "state": 2},
    ]
    snapshot = walkability.update(map_id, 0, operations, {"region": {"x": 0, "y": 20, "width": 40, "height": 10}})
    assert snapshot.mask[2, 5] == 1 and snapshot.mask[11, 21] == 2
    assert snapshot.mask[25, 35] == 2 and snapshot.mask[18, 35] == 0


def test_cas_concurrent_saves_exactly_one_winner(map_id):
    def save():
        try:
            return walkability.update(map_id, 0, [rect(2)], save=True).revision
        except ValueError:
            return "conflict"
    with ThreadPoolExecutor(max_workers=2) as executor:
        assert sorted(executor.map(lambda _: save(), range(2)), key=str) == [1, "conflict"]
    with pytest.raises(ValueError, match="revision"):
        walkability.update(map_id, None, [])


def test_routes_only_saved_mask_and_revision_not_source_brightness(map_id):
    params = {"waypoints": [{"x": 2, "y": 2}, {"x": 30, "y": 2}]}
    with pytest.raises(ValueError, match="尚未保存"):
        walkability_route.plan(map_id, params)
    walkability.update(map_id, 0, [rect(2)], save=True)
    result = walkability_route.plan(map_id, params)
    assert result["maskRevision"] == 1 and result["route"][0] == [2, 2]
    walkability_route.validate_follow(map_id, {"maskRevision": 1, "route": result["route"]})
    walkability.update(map_id, 1, [rect(1, x=20, width=1)], save=True)
    with pytest.raises(ValueError, match="版本"):
        walkability_route.validate_follow(map_id, {"maskRevision": 1, "route": result["route"]})
    with pytest.raises(ValueError, match="没有可走路线"):
        walkability_route.plan(map_id, params)
    with pytest.raises(ValueError, match="阻挡"):
        walkability_route.validate_follow(map_id, {"maskRevision": 2, "route": [[2, 2], [30, 2]]})


def test_corner_blocking_margin_and_grid(map_id):
    walkability.update(map_id, 0, [rect(2), rect(1, x=3, y=2, width=1, height=1),
                                  rect(1, x=2, y=3, width=1, height=1)], save=True)
    result = walkability_route.plan(map_id, {"waypoints": [[2, 2], [3, 3]]})
    assert result["length"] > 2  # Cannot cross blocked diagonal.
    with pytest.raises(ValueError, match="没有可走区域"):
        walkability_route.plan(map_id, {"waypoints": [[2, 2], [3, 3]], "margin": 1})
    coarse = walkability_route.plan(map_id, {"waypoints": [[10, 10], [30, 20]], "gridSize": 4})
    assert coarse["route"][0] == [10, 10] and coarse["route"][-1] == [30, 20]


def test_runtime_guard_runs_before_any_touch():
    import threading
    from types import SimpleNamespace
    from unittest.mock import Mock, patch

    from gamepilot.nav.follow_runtime import FollowRun
    run = object.__new__(FollowRun)
    run._delegation = None
    run._pulse_lock, run._lock = threading.Lock(), threading.RLock()
    run._paused, run._stop = False, threading.Event()
    run.owner = "manual:test"
    run.session = SimpleNamespace(realtime_input=Mock())
    run.safety_guard = Mock(side_effect=ValueError("changed mask"))
    with patch("gamepilot.nav.follow_runtime.check_session"), pytest.raises(ValueError, match="changed mask"):
        run._pulse(1, 0)
    run.session.realtime_input.assert_not_called()


def test_execution_guard_stops_after_mask_save_or_delete(map_id):
    walkability.update(map_id, 0, [rect(2)], save=True)
    guard = walkability.guard(map_id)
    guard()
    walkability.update(map_id, 1, [rect(1, width=1)], save=True)
    with pytest.raises(ValueError, match="已变化"):
        guard()
    guard = walkability.guard(map_id)
    (store.map_directory(map_id)/walkability.MASK_NAME).unlink()
    with pytest.raises(ValueError, match="已删除"):
        guard()


def test_large_candidate_requires_native_bounded_region():
    from gamepilot.nav.walkability_ops import rectangle
    with pytest.raises(ValueError, match="分区"):
        rectangle({"x": 0, "y": 0, "width": 5000, "height": 5000}, 5000, 5000)
    assert rectangle({"x": 100, "y": 100, "width": 400, "height": 400}, 5000, 5000) == (100, 100, 400, 400)


def test_limits_and_corrupt_mask_fail_closed(map_id):
    for operations in ([rect(2)]*257, [rect(3)], [rect(2, width=41)], [rect(2, source="oops")]):
        with pytest.raises(ValueError):
            walkability.update(map_id, 0, operations)
    (store.map_directory(map_id)/walkability.MASK_NAME).write_bytes(b"corrupt")
    with pytest.raises(ValueError, match="损坏"):
        walkability.load(map_id)


def test_rpc_registration_preview_apply_save_and_follow_absent_mask(map_id):
    class Server:
        def __init__(self):
            self.methods = {}
        def method(self, name):
            def register(handler):
                self.methods[name] = handler
                return handler
            return register
    server = Server()
    nav.register(server, object())
    load = server.methods["nav.walkability.load"]({"id": map_id})
    assert not load["saved"] and load["revision"] == 0
    for method in ("preview", "apply"):
        response = server.methods[f"nav.walkability.{method}"]({"id": map_id, "revision": 0, "operations": [rect(2)]})
        assert response["counts"]["walkable"] == 1200
    with pytest.raises(ValueError, match="尚未保存"):
        server.methods["nav.follow.start"]({"id": map_id, "deviceId": "device", "route": [[2, 2], [3, 3]]})
    result = server.methods["nav.walkability.save"]({"id": map_id, "revision": 0, "operations": [rect(2)]})
    assert result["saved"] and result["revision"] == 1
