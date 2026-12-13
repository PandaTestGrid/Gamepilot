"""Ground source: segmentation, depth geometry, or geometry vetoed by segmentation."""
from __future__ import annotations

import cv2
import numpy as np
import pytest

from gamepilot.core import depth_avoidance
from gamepilot.nav.follow_avoidance import validate_config
from gamepilot.nav.route_follow_config import parse_route_follow
from gamepilot.nav.route_follow_sensors import Sensed
from gamepilot.nav.route_frame import ground_source, plan_frame

from .test_geometry_floor import scene, wall

TEMPLATE = {"mode": "semantic", "conf": .25, "textPrompts": [], "examples": [],
            "walkable": {"classes": ["road"], "frames": 3, "key": "k"}}
FEET = [.5, .93]
ROAD = {"label": "road", "color": "#28dc28"}
WALL = {"label": "wall", "color": "#ff0000"}


def config(source=None, **patch):
    body = {"segmentation": TEMPLATE, "groundClasses": ["road"], "blockedClasses": ["wall"], "feet": FEET, **patch}
    if source:
        body["groundSource"] = source
    return parse_route_follow(body)


def sensed(depth, rgba=None, classes=None):
    rows, columns = depth.shape
    return Sensed(depth=depth.astype(np.float32), analysis=depth_avoidance.analyze(depth.astype(np.float32), {"maskEnabled": False}),
                  depth_image="data:image/png;base64,D", avoidance_image="data:image/png;base64,A",
                  rgba=np.zeros((rows, columns, 4), np.uint8) if rgba is None else rgba, classes=classes or [])


def avoidance():
    return validate_config({"backend": "cpu", "config": {"maskEnabled": False}})


def segmentation_mask(rows=58, columns=128, road=True, wall_rect=None):
    mask = np.zeros((rows, columns, 4), np.uint8)
    if road:
        mask[int(.3 * rows):] = (40, 220, 40, 255)
    if wall_rect:
        x0, y0, x1, y1 = wall_rect
        mask[int(y0 * rows):int(y1 * rows), int(x0 * columns):int(x1 * columns)] = (255, 0, 0, 255)
    return mask


# --- configuration -------------------------------------------------------------------------------

def test_segmentation_stays_the_default_source():
    assert config()["source"] == "segmentation"
    assert config("fused")["source"] == "fused" and config("segmentation")["source"] == "segmentation"


def test_geometry_needs_no_segmentation_configuration():
    parsed = parse_route_follow({"groundSource": "geometry", "feet": FEET})
    assert parsed["source"] == "geometry" and parsed["segmentation"] is None and parsed["ground"] == ()


@pytest.mark.parametrize("patch", [{"groundSource": "magic"}, {"groundSource": None}, {"groundSource": 3}])
def test_an_unknown_source_is_rejected(patch):
    with pytest.raises(ValueError):
        config(**patch)


@pytest.mark.parametrize("source", ["segmentation", "fused"])
def test_sources_that_use_the_model_still_require_its_configuration(source):
    with pytest.raises(ValueError):
        parse_route_follow({"groundSource": source, "feet": FEET})


def test_segmentation_requires_ground_classes_because_that_is_where_its_ground_comes_from():
    with pytest.raises(ValueError):
        config("segmentation", groundClasses=[])
    assert config("segmentation", blockedClasses=[])["blocked"] == ()


def test_fused_requires_obstacle_classes_not_ground_classes():
    # Geometry supplies the ground; the model is there only to name obstacles.
    assert config("fused", groundClasses=[])["ground"] == ()
    with pytest.raises(ValueError):
        config("fused", blockedClasses=[])


def test_fused_works_with_the_obstacle_classes_alone():
    body = {"groundSource": "fused", "feet": FEET, "segmentation": TEMPLATE, "blockedClasses": ["wall"]}
    parsed = parse_route_follow(body)
    assert parsed["source"] == "fused" and parsed["blocked"] == ("wall",) and parsed["ground"] == ()


# --- what the planner is given -------------------------------------------------------------------

def test_segmentation_passes_the_models_mask_through_untouched():
    original = sensed(scene(), segmentation_mask(), [ROAD])
    result, ground, blocked = ground_source(original, config())
    assert result is original and ground == ("road",) and blocked == ("wall",)


def test_geometry_replaces_the_mask_with_the_grown_floor_and_ignores_the_models_classes():
    depth = wall(scene())
    result, ground, blocked = ground_source(sensed(depth, segmentation_mask(road=False), [WALL]), config("geometry"))
    floor = result.rgba[..., 3] > 0
    assert ground == ("floor",) and blocked == () and result.classes == [{"label": "floor", "color": "#28dc28"}]
    assert floor.shape == depth.shape and floor[int(.9 * 115), 128] and not floor[int(.6 * 115), 128]   # floor yes, the wall no


def test_fused_removes_what_the_model_calls_an_obstacle_from_the_geometric_floor():
    depth = scene()                                                     # geometry alone sees only open floor
    mask = segmentation_mask(wall_rect=(.4, .6, .6, .8))                 # the model says there is a wall here
    result, _, _ = ground_source(sensed(depth, mask, [ROAD, WALL]), config("fused"))
    walkable = result.rgba[..., 3] > 0
    assert walkable.shape == mask.shape[:2]
    assert not walkable[int(.65 * 58):int(.75 * 58), int(.45 * 128):int(.55 * 128)].any()   # vetoed
    # Open floor stays. (The last three depth rows have no gradient to measure, so they are never floor.)
    assert walkable[int(.85 * 58):int(.96 * 58), int(.1 * 128):int(.9 * 128)].mean() > .95


def test_fused_never_adds_ground_the_geometry_did_not_find():
    geometric = scene()
    geometric[:int(.55 * 115)] = 0.05                                    # nothing floor-like in the upper half
    mask = segmentation_mask()                                            # the model calls the whole lower 70% road
    result, _, _ = ground_source(sensed(geometric, mask, [ROAD, WALL]), config("fused"))
    assert not (result.rgba[..., 3] > 0)[int(.35 * 58):int(.5 * 58)].any()


def test_fused_is_the_geometric_floor_when_the_model_finds_none_of_the_obstacles():
    mask = segmentation_mask()                                          # the model detected only road: no wall class present
    fused, _, _ = ground_source(sensed(scene(), mask, [ROAD]), config("fused"))
    only, _, _ = ground_source(sensed(scene(), mask, [ROAD]), config("geometry"))
    resized = cv2.resize((only.rgba[..., 3] > 0).astype(np.uint8), (128, 58), interpolation=cv2.INTER_NEAREST) > 0
    assert (fused.rgba[..., 3] > 0).sum() > 0 and np.array_equal(fused.rgba[..., 3] > 0, resized)


# --- planning with it ----------------------------------------------------------------------------

def plan(source, depth, mask=None, classes=None):
    route = config(source) if source != "geometry" else parse_route_follow({"groundSource": "geometry", "feet": FEET})
    return plan_frame(np.zeros((90, 160, 3), np.uint8), sense=lambda image: sensed(depth, mask, classes), plan=None,
                      route=route, avoidance=avoidance())


def test_geometry_alone_plans_a_route_around_an_object_without_any_segmentation():
    result = plan("geometry", wall(scene(), x0=.35, x1=.65, y0=.40, y1=.70))
    assert result.route.status == "ok"
    assert not any(.35 <= x <= .65 and .40 <= y <= .70 for x, y in result.route.points)
    assert any(x < .35 or x > .65 for x, y in result.route.points if .45 < y < .65)       # it goes around
    assert result.ground_mesh.startswith("M")                                                # and has its grid


def test_geometry_reports_no_route_when_there_is_no_floor_at_the_feet():
    result = plan("geometry", np.full((115, 256), .5))
    assert result.route.status != "ok" and result.route.reason


def test_the_overlay_follows_the_chosen_source():
    # Close things that are not the floor are what gets painted; the geometric floor itself is not.
    depth = scene()
    depth[int(.55 * 115):int(.85 * 115), int(.45 * 256):int(.55 * 256)] = .97
    result = plan("geometry", depth)
    assert result.sensed.avoidance_image.startswith("data:image/png")
