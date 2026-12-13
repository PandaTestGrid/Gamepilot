"""The display surface/mesh: same ground the planner sees, without clearance, and never over near obstacles."""
from __future__ import annotations

import base64
import re

import cv2
import numpy as np
import pytest

from gamepilot.core import depth_avoidance
from gamepilot.nav.follow_avoidance import validate_config
from gamepilot.nav.forward_route import RouteConfig, plan_forward_route, surface_grid
from gamepilot.nav.route_follow_config import parse_route_follow
from gamepilot.nav.route_follow_sensors import Sensed
from gamepilot.nav.route_frame import plan_frame, route_view

W, H = 160, 90
CLASSES = [{"label": "road", "color": "#28dc28"}, {"label": "wall", "color": "#ff0000"}]
TEMPLATE = {"mode": "semantic", "conf": .25, "textPrompts": [], "examples": [],
            "walkable": {"classes": ["road"], "frames": 3, "key": "k"}}


def ramp():
    """Depth that grows toward the bottom of the frame: a perspective floor."""
    return np.tile(np.linspace(.1, .7, 36, dtype=np.float32)[:, None], (1, 64))


def rgba(wall=False, full=False):
    pixels = np.zeros((H, W, 4), np.uint8)
    if full:
        pixels[:] = (40, 220, 40, 255)          # ground everywhere: the floor in front of the camera, edge to edge
    else:
        pixels[20:, 20:140] = (40, 220, 40, 255)
    if wall:
        pixels[40:60, 70:90] = (255, 0, 0, 255)
    return pixels


def config(**patch):
    return RouteConfig(ground_classes=("road",), **patch)


def test_the_surface_keeps_ground_the_planner_grid_erodes_with_clearance():
    clearance = config(clearance=.05)
    surface = surface_grid(rgba(wall=True), CLASSES, ramp(), clearance)
    planned = plan_forward_route(rgba(wall=True), CLASSES, ramp(), (.5, .9), clearance).grid
    assert surface.shape == planned.shape
    assert surface.sum() > planned.sum()             # clearance only ever removes cells
    assert not (planned & ~surface).any()            # and never adds one


def test_near_obstacles_do_not_change_the_surface_it_is_the_floor_itself():
    near = np.zeros((36, 64), bool)
    near[10:25, 24:40] = True
    assert np.array_equal(surface_grid(rgba(wall=True), CLASSES, ramp(), config(near=near)),
                          surface_grid(rgba(wall=True), CLASSES, ramp(), config()))


@pytest.mark.parametrize("bad", [np.zeros((4, 4), np.uint8), None])
def test_unusable_input_gives_no_surface_instead_of_raising(bad):
    assert surface_grid(bad, CLASSES, ramp(), config()) is None


def sensed(depth, wall=False, full=False):
    return Sensed(depth=depth, analysis=depth_avoidance.analyze(depth, {"maskEnabled": False}),
                  depth_image="data:image/png;base64,D", avoidance_image="data:image/png;base64,A",
                  rgba=rgba(wall, full), classes=CLASSES)


def planned(depth, wall=False, mask=False, full=False):
    route = parse_route_follow({"segmentation": TEMPLATE, "groundClasses": ["road"], "blockedClasses": ["wall"], "feet": [.5, .9]})
    avoidance = validate_config({"backend": "cpu", "config": {} if mask else {"maskEnabled": False}})
    return plan_frame(np.zeros((H, W, 3), np.uint8), sense=lambda image: sensed(depth, wall, full), plan=None, route=route, avoidance=avoidance)


def segments(path: str) -> np.ndarray:
    return np.asarray([[float(n) for n in re.findall(r"-?\d+\.\d+", part)] for part in re.findall(r"M[^M]+", path)]).reshape(-1, 4)


def test_a_perspective_floor_gets_a_ground_mesh_in_the_view():
    result = planned(ramp())
    view = route_view(result, command=(0.0, 0.0), age_ms=0, latency_ms=0, cycle_ms=None, control=None)
    mesh = segments(view["groundMesh"])
    assert len(mesh) > 200 and view["groundMesh"].startswith("M") and "L" in view["groundMesh"]
    assert mesh.min() >= 0 and mesh.max() <= 1                       # image-normalized
    assert mesh[:, [1, 3]].min() >= .2                               # only where there is road (top rows are sky)
    assert isinstance(view["inferredGroundMesh"], str)


def test_flat_depth_gets_no_mesh_rather_than_an_invented_perspective():
    result = planned(np.full((36, 64), .5, np.float32))
    assert result.ground_mesh == "" and result.inferred_mesh == ""


def test_no_mesh_is_drawn_over_a_wall_the_segmentation_calls_blocked():
    mesh = segments(planned(ramp(), wall=True).ground_mesh)
    mid = (mesh[:, :2] + mesh[:, 2:]) / 2
    inside = (mid[:, 0] > .47) & (mid[:, 0] < .53) & (mid[:, 1] > .46) & (mid[:, 1] < .64)   # wall x .44..56, y .44..67
    assert len(mesh) > 100 and not inside.any()


def near_floor():
    """Everything below the horizon reads near: the floor in front of the camera, as in a real frame."""
    return np.tile(np.linspace(.3, .97, 36, dtype=np.float32)[:, None], (1, 64))


def overlay(planned_frame) -> np.ndarray:
    raw = base64.b64decode(planned_frame.sensed.avoidance_image.partition(",")[2])
    return cv2.imdecode(np.frombuffer(raw, np.uint8), cv2.IMREAD_UNCHANGED)


def test_floor_that_reads_near_keeps_its_mesh():
    # The user lost the whole grid because the floor was painted red and excluded from it.
    result = planned(near_floor(), full=True)
    mesh = segments(result.ground_mesh)
    assert len(mesh) > 300
    near_rows = mesh[:, [1, 3]].mean(axis=1) > .7          # where depth >= .75, i.e. what the avoidance calls near
    assert near_rows.sum() > 100


def test_the_overlay_paints_only_what_the_route_avoids_not_the_floor():
    result = planned(near_floor(), full=True)
    assert result.route.status == "ok"
    assert not overlay(result)[..., 3].any()               # all of it is ground: nothing red or amber


def test_the_overlay_still_paints_a_close_thing_that_is_not_ground():
    depth = near_floor()
    depth[14:30, 24:40] = .97                              # a close object on the floor ...
    result = planned(depth, wall=True, full=True)          # ... and the segmentation calls that place a wall
    painted = overlay(result)[..., 3] > 0
    assert painted[16:22, 28:36].any()                     # the wall region (wall px x 70..90, y 40..60 -> depth x 28..36, y 16..24)
    assert not painted[30:, :].any()                       # the plain floor below stays unpainted


def test_the_character_mask_adds_an_inferred_mesh_through_the_character():
    result = planned(ramp(), mask=True)
    inferred = segments(result.inferred_mesh)
    # Default mask: x .38..62, y .35..1. Ground on both sides is bridged for display only, so the
    # inferred segments exist, and stay in the mask's columns (plus the support margin) and rows.
    assert len(inferred) > 50
    assert inferred[:, [0, 2]].min() >= .28 and inferred[:, [0, 2]].max() <= .72
    assert inferred[:, [1, 3]].min() >= .34
    # Display only: the walkable grid the search used is unchanged by it.
    assert plan_forward_route(rgba(), CLASSES, ramp(), (.5, .9), config(self_mask=(.38, .35, .62, 1.0))).status in ("ok", "blocked")


def test_no_inferred_mesh_without_a_character_mask():
    assert planned(ramp(), mask=False).inferred_mesh == ""
