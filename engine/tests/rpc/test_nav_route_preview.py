"""nav.route.preview plans one frame with the shared code; sensors are faked."""
from __future__ import annotations

import base64
from typing import Any

import cv2
import numpy as np
import pytest

from gamepilot.core import depth_avoidance
from gamepilot.nav.route_follow_sensors import Sensed
from gamepilot.rpc import nav_route_preview

TEMPLATE = {"mode": "semantic", "conf": .25, "textPrompts": [], "examples": [],
            "walkable": {"classes": ["road"], "frames": 3, "key": "route:d"}}
ROUTE = {"segmentation": TEMPLATE, "groundClasses": ["road"], "blockedClasses": [], "feet": [.5, .9]}
AVOIDANCE = {"backend": "cpu", "config": {"maskEnabled": False}}


def image_url():
    ok, encoded = cv2.imencode(".jpg", np.full((90, 160, 3), 90, np.uint8))
    assert ok
    return "data:image/jpeg;base64," + base64.b64encode(encoded).decode("ascii")


def sensed(depth=None, wall=False):
    depth = np.full((36, 64), .5, np.float32) if depth is None else depth
    rgba = np.zeros((90, 160, 4), np.uint8)
    rgba[20:, 20:140] = (40, 220, 40, 255)
    if wall:
        rgba[28:62, 60:100] = (255, 0, 0, 255)      # x .375..625, y .31..69
    return Sensed(depth=depth, analysis=depth_avoidance.analyze(depth, {"maskEnabled": False}),
                  depth_image="data:image/png;base64,D", avoidance_image="data:image/png;base64,A",
                  rgba=rgba, classes=[{"label": "road", "color": "#28dc28"}, {"label": "wall", "color": "#ff0000"}],
                  depth_ms=11., segmentation_ms=22.)


@pytest.fixture
def preview(monkeypatch):
    handlers: dict[str, Any] = {}

    class Server:
        def method(self, name):
            def register(handler):
                handlers[name] = handler
                return handler
            return register

    nav_route_preview.register(Server(), None)
    seen: dict[str, Any] = {}

    def fake_make_sense(pool, **kwargs):
        seen.update(kwargs)
        return lambda frame: sensed(seen.get("depth_override"), seen.get("wall", False))

    monkeypatch.setattr(nav_route_preview, "make_sense", fake_make_sense)
    handlers["seen"] = seen
    return handlers


def call(preview, **patch):
    params = {"image": image_url(), "routeFollow": ROUTE, "avoidance": AVOIDANCE, **patch}
    return preview["nav.route.preview"](params)


def test_registers_one_method():
    handlers: dict[str, Any] = {}

    class Server:
        def method(self, name):
            return lambda handler: handlers.setdefault(name, handler)

    nav_route_preview.register(Server(), None)
    assert set(handlers) == {"nav.route.preview"}


def test_returns_the_route_in_the_same_shape_a_run_publishes(preview):
    view = call(preview)
    assert view["status"] == "ok" and len(view["points"]) >= 2
    assert view["goal"][0] == pytest.approx(.5, abs=.02)
    assert view["size"] == [160, 90] and view["depthSize"] == [64, 36]
    assert view["grid"]["width"] * view["grid"]["height"] == len(base64.b64decode(view["grid"]["data"]))
    assert view["depthImage"].startswith("data:image/png") and view["avoidanceImage"].startswith("data:image/png")
    assert view["avoidance"]["decision"] in ("forward", "stop", "left", "right", "lateral_left", "lateral_right")
    # A preview steers nothing and says so.
    assert view["command"] == [0.0, 0.0] and view["control"] is None and view["ageMs"] == 0
    assert view["timings"]["depthMs"] == 11 and view["timings"]["segmentationMs"] == 22 and view["timings"]["segmentationWaitMs"] == 0 and view["timings"]["cycleMs"] is None
    assert view["latencyMs"] >= 0


def test_the_sensors_are_built_from_the_users_configuration(preview):
    call(preview, avoidance={"backend": "gpu", "config": {"maskEnabled": False, "nearThreshold": 30}})
    seen = preview["seen"]
    assert seen["backend"] == "gpu" and seen["avoidance"]["nearThreshold"] == 30.0
    assert seen["segmentation"]["mode"] == "semantic" and seen["target_id"] == "route-preview"


def test_a_close_non_ground_obstacle_is_avoided_exactly_as_in_a_run(preview):
    depth = np.full((36, 64), .5, np.float32)
    depth[10:25, 24:40] = .76
    preview["seen"].update(depth_override=depth, wall=True)
    view = call(preview)
    wall = (.375, .31, .625, .69)
    assert view["status"] == "ok"
    assert not any(wall[0] <= x <= wall[2] and wall[1] <= y <= wall[3] for x, y in view["points"])
    assert min(max(wall[0] - x, x - wall[2], 0) for x, y in view["points"] if wall[1] <= y <= wall[3]) > .03


def test_floor_that_reads_near_is_not_an_obstacle_in_the_preview_either(preview):
    depth = np.tile(np.linspace(.3, .97, 36, dtype=np.float32)[:, None], (1, 64))   # the whole floor reads near
    preview["seen"]["depth_override"] = depth
    view = call(preview)
    assert view["status"] == "ok" and all(abs(x - .5) < .03 for x, _ in view["points"])


def test_previous_goal_is_used_for_hysteresis(preview):
    fresh = call(preview)["goal"]
    one_row_nearer = [fresh[0], fresh[1] + .035]
    assert call(preview, previousGoal=one_row_nearer)["goal"][1] == pytest.approx(one_row_nearer[1], abs=1e-3)


@pytest.mark.parametrize("patch", [
    {"image": "not an image"}, {"image": 5}, {"routeFollow": None}, {"routeFollow": {**ROUTE, "feet": [3, 3]}},
    {"avoidance": None}, {"avoidance": {"backend": "tpu"}}, {"previousGoal": [1]}, {"previousGoal": "x"}, {"bogus": 1},
])
def test_bad_parameters_are_rejected(preview, patch):
    with pytest.raises(ValueError):
        call(preview, **patch)


def test_geometry_source_previews_without_any_segmentation_configuration(preview):
    from tests.nav.test_geometry_floor import scene
    preview["seen"]["depth_override"] = scene(58, 128).astype(np.float32)
    view = call(preview, routeFollow={"groundSource": "geometry", "feet": [.5, .93]})
    assert view["status"] == "ok" and len(view["points"]) >= 2
    assert preview["seen"]["segmentation"] is None          # no segmentation template reached the sensors
    assert view["groundMesh"].startswith("M")


@pytest.mark.parametrize("source", ["segmentation", "fused"])
def test_the_other_sources_still_need_the_segmentation_configuration(preview, source):
    with pytest.raises(ValueError):
        call(preview, routeFollow={"groundSource": source, "feet": [.5, .93]})
