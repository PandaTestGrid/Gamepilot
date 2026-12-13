"""Near obstacles: the floor that reads "near" is walkable; close things that are not ground get a wider berth."""
from __future__ import annotations

import numpy as np
import pytest

from gamepilot.core import depth_avoidance
from gamepilot.nav.forward_route import RouteConfig, ground_pixels, plan_forward_route

W, H = 160, 90
CLASSES = [{"label": "road", "color": "#28dc28"}, {"label": "wall", "color": "#ff0000"}]
ANCHOR = (.5, .9)
WALL = (255, 0, 0, 255)


def scene(*walls):
    """All road, plus wall rectangles given as (x0, y0, x1, y1) in mask pixels."""
    rgba = np.zeros((H, W, 4), np.uint8)
    rgba[:] = (40, 220, 40, 255)
    for x0, y0, x1, y1 in walls:
        rgba[y0:y1, x0:x1] = WALL
    return rgba


def flat_depth():
    return np.full((36, 64), .5, np.float32)


def near_over(x0, y0, x1, y1, shape=(36, 64)):
    near = np.zeros(shape, bool)
    near[y0:y1, x0:x1] = True
    return near


def plan(rgba, near=None, **kwargs):
    config = RouteConfig(ground_classes=("road",), blocked_classes=("wall",), clearance=0, near=near)
    return plan_forward_route(rgba, CLASSES, flat_depth(), ANCHOR, config, **kwargs)


def gap(route, rect):
    """Smallest horizontal distance of the route to a rectangle, in image widths, over the rows it spans."""
    left, top, right, bottom = rect
    distances = [max(left - x, x - right, 0) for x, y in route.points if top <= y <= bottom]
    return min(distances) if distances else 1.0


def test_the_floor_reading_near_is_still_walkable():
    # The user's frame: depth is relative, so all the ground in front of the character reads near.
    floor = near_over(0, 14, 64, 36)                   # the whole lower ground, as the avoidance paints it
    straight, blocked = plan(scene()), plan(scene(), floor)
    assert blocked.status == "ok" and blocked.goal[1] < .2
    assert blocked.points == straight.points and np.array_equal(blocked.grid, straight.grid)


def test_a_patch_of_floor_in_front_that_reads_near_does_not_divert_the_route():
    route = plan(scene(), near_over(24, 10, 40, 25))   # a close-looking patch, but it is all ground
    assert route.status == "ok" and all(abs(x - .5) < .02 for x, _ in route.points)


def test_a_near_obstacle_that_is_not_ground_gets_a_wider_berth():
    wall = (70, 30, 90, 60)                            # x .4375..5625, y .333..667
    rect = (.4375, .333, .5625, .667)
    obstacle = near_over(28, 12, 36, 24)               # the same place in depth coordinates
    without, with_near = plan(scene(wall)), plan(scene(wall), obstacle)
    assert without.status == "ok" and with_near.status == "ok"
    assert gap(with_near, rect) > gap(without, rect) + .02     # it keeps its distance from what is close


def test_the_berth_is_only_around_the_obstacle():
    wall = (70, 30, 90, 60)
    grid = plan(scene(wall), near_over(28, 12, 36, 24)).grid
    plain = plan(scene(wall)).grid
    assert (plain & ~grid).sum() > 0                   # cells next to the obstacle were given up
    assert not (grid & ~plain).any()                   # and none were added
    assert np.array_equal(grid[:, :20], plain[:, :20])  # far from it nothing changed


def test_a_near_wall_across_the_road_stops_the_route_further_back_than_a_far_one():
    wall = (0, 20, 160, 40)                            # full width, y .222..444
    near = near_over(0, 8, 64, 16)
    far_wall, near_wall = plan(scene(wall)), plan(scene(wall), near)
    assert far_wall.status == "ok" and near_wall.status == "ok"
    assert near_wall.goal[1] > far_wall.goal[1] >= .444   # stops in front of it, and keeps a berth


def test_a_near_wall_right_in_front_leaves_no_route_instead_of_walking_into_it():
    wall = (0, 40, 160, 60)                            # y .444..667, the feet are at .9
    result = plan(scene(wall), near_over(0, 16, 64, 24))
    assert result.status == "no_path" and result.reason


def test_a_berth_far_from_the_edges_does_not_block_the_screen_border_or_the_feet():
    obstacle = near_over(4, 4, 10, 10)
    result = plan(scene((16, 16, 40, 40)), obstacle)
    assert result.grid[-1, 35:45].all()                # the feet row at the bottom edge stays walkable
    assert result.grid[5:-5, -1].all() and result.status == "ok"


def test_close_unknown_pixels_count_as_obstacles_too():
    rgba = scene()
    rgba[30:60, 70:90] = 0                             # nothing classified there
    obstacle = near_over(28, 12, 36, 24)
    rect = (.4375, .333, .5625, .667)
    assert gap(plan(rgba, obstacle), rect) > gap(plan(rgba), rect) + .02


def test_an_all_false_mask_is_the_same_as_no_mask():
    nothing = np.zeros((36, 64), bool)
    with_mask, without = plan(scene((70, 30, 90, 60)), nothing), plan(scene((70, 30, 90, 60)))
    assert np.array_equal(with_mask.grid, without.grid)
    assert with_mask.points == without.points and with_mask.goal == without.goal


def test_the_mask_may_have_a_different_resolution_than_the_depth():
    wall = (70, 30, 90, 60)
    rect = (.4375, .333, .5625, .667)
    coarse = near_over(14, 6, 18, 12, shape=(18, 32))
    assert gap(plan(scene(wall), coarse), rect) > gap(plan(scene(wall)), rect) + .02


def test_inputs_are_not_modified():
    near = near_over(24, 10, 40, 25)
    rgba = scene((70, 30, 90, 60))
    before_near, before_rgba = near.copy(), rgba.copy()
    plan(rgba, near)
    assert np.array_equal(near, before_near) and np.array_equal(rgba, before_rgba)


@pytest.mark.parametrize("bad", [np.zeros((36, 64), np.uint8), np.zeros((36, 64, 1), bool), np.zeros(10, bool), [[True]]])
def test_a_malformed_mask_is_reported_not_raised(bad):
    assert plan(scene(), bad).status == "invalid"


def test_ground_pixels_are_exactly_what_the_palette_calls_walkable():
    rgba = scene((70, 30, 90, 60))
    rgba[0:5] = 0
    config = RouteConfig(ground_classes=("road",), blocked_classes=("wall",))
    ground = ground_pixels(rgba, CLASSES, config)
    assert ground.shape == (H, W) and ground[70, 10] and not ground[40, 80] and not ground[2, 10]
    assert ground_pixels(np.zeros((2, 2), np.uint8), CLASSES, config) is None


def test_near_mask_is_exactly_the_red_overlay_of_the_avoidance():
    ramp = np.tile(np.linspace(0, 1, 64, dtype=np.float32), (36, 1))   # near on the right
    cfg = {"maskEnabled": False}
    near = depth_avoidance.near_mask(ramp, cfg)
    _, overlay = depth_avoidance.analyze_with_image(ramp, cfg)
    # BGRA: near is (0, 0, 255), warning-only is (0, 191, 255); only the green channel tells them apart.
    red = (overlay[..., 2] == 255) & (overlay[..., 1] == 0) & (overlay[..., 0] == 0) & (overlay[..., 3] == 255)
    assert near.dtype == bool and near.any() and not near.all()
    assert np.array_equal(near, red)
    near_again, warning = depth_avoidance.masks(ramp, cfg)
    assert np.array_equal(near_again, near) and (warning | ~near).all()   # near is a subset of warning


def test_the_character_mask_is_not_a_near_obstacle():
    solid = np.full((36, 64), .95, np.float32)                          # everything is close
    visible = depth_avoidance.near_mask(solid, {"maskEnabled": False})
    masked = depth_avoidance.near_mask(solid, {"maskLeft": .3, "maskRight": .7, "maskTop": .3, "maskBottom": 1.0})
    assert masked.sum() < visible.sum()
    assert not masked[20:, 22:42].any()                                 # the character's own pixels
