"""Draft connectivity, bounded conservative A*, and saved-only execution boundary."""
import base64

import cv2
import numpy as np
import pytest

from gamepilot.nav import pathfind, store, walkability, walkability_route
from gamepilot.nav import walkability_analysis as analysis
from gamepilot.rpc import nav_walkability


@pytest.fixture
def map_id(tmp_path, monkeypatch):
    monkeypatch.setenv("GAMEPILOT_CONFIG_DIR", str(tmp_path))
    return store.create_from_image("analysis", np.full((30, 40, 3), 220, np.uint8)).id


def rect(state=2, **extra):
    return {"kind": "rect", "x": 0, "y": 0, "width": 40, "height": 30, "state": state, **extra}


def analyze(map_id, **params):
    return analysis.analyze(map_id, {"revision": 0, "operations": [rect()], **params})


def test_rpc_registration_candidate_non_persistent_and_saved_routes_unchanged(map_id):
    methods = {}

    class Server:
        def method(self, name):
            def register(handler):
                methods[name] = handler
                return handler
            return register

    nav_walkability.register(Server())
    result = methods["nav.walkability.analyze"]({"id": map_id, "revision": 0, "candidate": {},
                                                "start": {"x": 2, "y": 2}, "end": {"x": 30, "y": 20}})
    assert result["pathFound"] and result["revision"] == 0
    assert result["route"][0] == [2, 2] and result["route"][-1] == [30, 20]
    assert not (store.map_directory(map_id)/walkability.MASK_NAME).exists()
    with pytest.raises(ValueError, match="尚未保存"):
        walkability_route.plan(map_id, {"waypoints": [[2, 2], [30, 20]]})
    walkability.update(map_id, 0, [rect()], save=True)
    before = (store.map_directory(map_id)/walkability.MASK_NAME).read_bytes()
    result = analyze(map_id, revision=1, operations=[rect(1)])
    assert result["componentCount"] == 0
    assert (store.map_directory(map_id)/walkability.MASK_NAME).read_bytes() == before
    with pytest.raises(ValueError, match="冲突"):
        analyze(map_id)


def test_four_connected_components_do_not_join_diagonal_or_unknown(map_id):
    result = analyze(map_id, operations=[rect(width=1, height=1), rect(x=1, y=1, width=1, height=1)],
                     start={"x": 0, "y": 0}, end={"x": 1, "y": 1})
    assert result["componentCount"] == 2
    assert not result["pathFound"] and result["reason"] == "disconnected" and "route" not in result
    image = cv2.imdecode(np.frombuffer(base64.b64decode(result["connectivityPreview"].split(",")[1]), np.uint8),
                         cv2.IMREAD_UNCHANGED)
    assert image.shape == (30, 40, 4)
    assert image[0, 0, 3] and image[1, 1, 3] and not image[0, 1, 3]
    assert not np.array_equal(image[0, 0], image[1, 1])


@pytest.mark.parametrize(("params", "reason"), [
    ({}, "endpoints_required"),
    ({"start": {"x": 0, "y": 0}}, "invalid_end"),
    ({"end": {"x": 0, "y": 0}}, "invalid_start"),
    ({"start": [1, 2], "end": {"x": 2, "y": 2}}, "invalid_start"),
    ({"start": {"x": 40, "y": 2}, "end": {"x": 2, "y": 2}}, "invalid_start"),
    ({"start": {"x": 2, "y": 2}, "end": {"x": -1, "y": 2}}, "invalid_end"),
])
def test_endpoint_reasons(map_id, params, reason):
    result = analyze(map_id, **params)
    assert not result["pathFound"] and result["reason"] == reason


@pytest.mark.parametrize("value", [True, None, float("nan"), float("inf"), 1.5, "2", -1, 10**1000])
def test_finite_integer_endpoints(map_id, value):
    result = analyze(map_id, start={"x": value, "y": 2}, end={"x": 3, "y": 3})
    assert result["reason"] == "invalid_start"


@pytest.mark.parametrize(("name", "value"), [("margin", True), ("margin", 65), ("margin", float("nan")),
                                                 ("gridSize", 0), ("gridSize", 33), ("gridSize", 1.5)])
def test_invalid_options_raise_before_candidate(map_id, name, value, monkeypatch):
    monkeypatch.setattr(walkability, "update", lambda *a, **k: pytest.fail("must validate before update"))
    with pytest.raises(ValueError, match=name):
        analyze(map_id, **{name: value})


def test_margin_unknown_blocked_and_border_are_fail_closed(map_id):
    endpoints = {"start": {"x": 2, "y": 2}, "end": {"x": 30, "y": 20}}
    for state in (0, 1):
        result = analyze(map_id, operations=[rect(), rect(state, x=2, y=2, width=1, height=1)], **endpoints)
        assert result["reason"] == "blocked_start"
    result = analyze(map_id, margin=1, start={"x": 0, "y": 0}, end={"x": 3, "y": 3})
    assert result["reason"] == "blocked_start"
    result = analyze(map_id, margin=2, **endpoints)
    assert result["pathFound"]
    available = walkability_route.safe_mask(walkability.update(map_id, 0, [rect()]), 2)
    walkability_route.validate(available, [pathfind.Cell(*point) for point in result["route"]])


def test_conservative_grid_and_exact_endpoints(map_id):
    endpoints = {"start": {"x": 2, "y": 2}, "end": {"x": 30, "y": 20}}
    result = analyze(map_id, gridSize=4, **endpoints)
    assert result["pathFound"] and result["route"][0] == [2, 2] and result["route"][-1] == [30, 20]
    result = analyze(map_id, gridSize=4, operations=[rect(), rect(0, width=1, height=1)], **endpoints)
    assert result["reason"] == "grid_blocked_start"  # No snapping to another block.
    result = analyze(map_id, gridSize=4, start={"x": 38, "y": 28}, end={"x": 30, "y": 20})
    assert result["reason"] == "grid_blocked_start"  # Partial edge blocks include out-of-map pixels.


def test_equal_endpoint_is_exact_single_point(map_id):
    result = analyze(map_id, start={"x": 3, "y": 3}, end={"x": 3, "y": 3})
    assert result["pathFound"] and result["reason"] is None and result["route"] == [[3, 3]]


def test_search_route_and_pixel_budgets(map_id, monkeypatch):
    endpoints = {"start": {"x": 2, "y": 2}, "end": {"x": 30, "y": 20}}
    monkeypatch.setattr(analysis, "MAX_EXPANSIONS", 1)
    assert analyze(map_id, **endpoints)["reason"] == "search_limit"
    monkeypatch.setattr(analysis, "MAX_EXPANSIONS", 100_000)
    monkeypatch.setattr(analysis, "MAX_ROUTE_POINTS", 2)
    assert analyze(map_id, **endpoints)["reason"] == "route_limit"
    monkeypatch.setattr(analysis, "MAX_PIXELS", 100)
    monkeypatch.setattr(walkability, "update", lambda *a, **k: pytest.fail("must reject before update"))
    with pytest.raises(ValueError, match="像素上限"):
        analyze(map_id)


def test_corner_obstacles_are_not_crossed(map_id):
    operations = [rect(), rect(1, x=3, y=2, width=1, height=1), rect(1, x=2, y=3, width=1, height=1)]
    result = analyze(map_id, operations=operations, start={"x": 2, "y": 2}, end={"x": 3, "y": 3})
    assert result["pathFound"] and len(result["route"]) > 2
    snapshot = walkability.update(map_id, 0, operations)
    walkability_route.validate(walkability_route.safe_mask(snapshot), [pathfind.Cell(*p) for p in result["route"]])


def test_coarse_disconnection_does_not_erase_narrow_unknown_wall(map_id):
    # Native 1px gap connects both sides; coarse all-pixel reduction closes it.
    result = analyze(map_id, operations=[rect(), rect(0, x=19, width=1, height=29)], gridSize=4,
                     start={"x": 2, "y": 2}, end={"x": 30, "y": 20})
    assert result["componentCount"] == 1 and result["reason"] == "grid_disconnected"


def test_large_native_components_have_bounded_preview():
    labels = np.ones((7, 2001), np.int32)
    labels[:, 1000:] = 2
    url, width, height = analysis._preview(labels)
    image = cv2.imdecode(np.frombuffer(base64.b64decode(url.split(",")[1]), np.uint8), cv2.IMREAD_UNCHANGED)
    assert width == 1600 and height <= 1600 and image.shape[:2] == (height, width)
    assert not np.array_equal(image[0, 0], image[0, -1])
