"""nav.route.plan requires a saved independent native mask, never grayscale."""
from typing import Any

import numpy as np
import pytest

from gamepilot.nav import store, walkability
from gamepilot.rpc import nav


class FakeServer:
    def __init__(self):
        self.methods = {}

    def method(self, name):
        def register(handler):
            self.methods[name] = handler
            return handler
        return register


@pytest.fixture
def plan(tmp_path, monkeypatch):
    monkeypatch.setenv("GAMEPILOT_CONFIG_DIR", str(tmp_path))
    server = FakeServer()
    nav.register(server, object())
    return server.methods["nav.route.plan"]


def create_mask(image=None, operations=None):
    if image is None:
        image = np.full((30, 40, 3), 255, np.uint8)
    navmap = store.create_from_image("route", image, coverage=np.ones(image.shape[:2], bool))
    walkability.update(navmap.id, 0, operations, candidate={}, save=True)
    return navmap.id


def test_plan_returns_route_between_waypoints(plan: Any):
    map_id = create_mask()
    result = plan({"id": map_id, "waypoints": [{"x": 2, "y": 2}, {"x": 30, "y": 2}]})
    assert result["mapId"] == map_id and result["maskRevision"] == 1
    assert result["route"][0] == [2, 2] and result["route"][-1] == [30, 2]
    assert result["length"] == len(result["route"])


def test_wall_blocks_route(plan):
    image = np.full((30, 40, 3), 255, np.uint8)
    image[:, 20] = 0
    map_id = create_mask(image)
    with pytest.raises(ValueError, match="没有可走路线"):
        plan({"id": map_id, "waypoints": [[2, 2], [35, 2]]})


@pytest.mark.parametrize("waypoints", [[{"x": 1, "y": 1}], [{"x": True, "y": 1}, {"x": 3, "y": 3}], [[float("nan"), 1], [2, 2]]])
def test_bad_waypoints_rejected(plan, waypoints):
    with pytest.raises(ValueError):
        plan({"id": create_mask(), "waypoints": waypoints})


def test_missing_mask_never_uses_bright_original(plan):
    navmap = store.create_from_image("unsaved", np.full((30, 40, 3), 255, np.uint8))
    with pytest.raises(ValueError, match="尚未保存导航遮罩"):
        plan({"id": navmap.id, "waypoints": [[2, 2], [3, 3]]})


def test_processing_metadata_and_threshold_cannot_override_saved_mask(plan):
    map_id = create_mask(operations=[{"kind": "rect", "x": 20, "y": 0, "width": 1, "height": 30, "state": 1}])
    store.save_patch(map_id, {"processing": {"invert": True}})
    with pytest.raises(ValueError, match="没有可走路线"):
        plan({"id": map_id, "waypoints": [[2, 2], [35, 2]], "walkableThreshold": 0})
