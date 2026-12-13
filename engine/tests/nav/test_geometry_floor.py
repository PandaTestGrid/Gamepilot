"""geometry_floor: the floor grown from the feet over synthetic depth scenes."""
from __future__ import annotations

import cv2
import numpy as np
import pytest

from gamepilot.nav.geometry_floor import grow_floor

FEET = (0.5, 0.93)


def scene(rows=115, columns=256, slope=1.2, horizon=0.30, curve=0.0):
    """Perspective floor below the horizon (disparity grows toward the bottom), far background above it."""
    y = (np.arange(rows) + 0.5) / rows
    below = np.clip(y - horizon, 0, None)
    column = np.clip(slope * below + curve * below**2, 0, 1)
    return np.tile(column[:, None], (1, columns)).astype(np.float64)


def wall(depth, x0=0.40, x1=0.60, y0=0.45, y1=0.75, value=0.70):
    rows, columns = depth.shape
    out = depth.copy()
    out[int(y0 * rows):int(y1 * rows), int(x0 * columns):int(x1 * columns)] = value   # vertical surface: no vertical gradient
    return out


def region(mask, x0, x1, y0, y1):
    rows, columns = mask.shape
    return mask[int(y0 * rows):int(y1 * rows), int(x0 * columns):int(x1 * columns)]


def test_floor_below_the_horizon_is_found_and_the_sky_is_not():
    floor = grow_floor(scene(), FEET)
    assert region(floor, 0.1, 0.9, 0.5, 0.98).mean() > 0.95
    assert not region(floor, 0, 1, 0.0, 0.28).any()          # far background above the horizon


def test_an_object_in_the_way_is_cut_out_of_the_floor():
    floor = grow_floor(wall(scene()), FEET)
    assert not region(floor, 0.42, 0.58, 0.48, 0.72).any()   # the wall itself
    assert region(floor, 0.05, 0.30, 0.50, 0.95).mean() > 0.9   # the floor beside it is still floor
    assert region(floor, 0.1, 0.9, 0.85, 0.98).mean() > 0.95    # and in front of it


def test_a_wall_does_not_let_the_floor_leak_onto_what_is_behind_it():
    # A wall across the whole width: what is behind it has floor-like disparity but cannot be reached.
    floor = grow_floor(wall(scene(), x0=0.0, x1=1.0, y0=0.50, y1=0.60), FEET)
    assert not region(floor, 0.0, 1.0, 0.31, 0.49).any()
    assert region(floor, 0.1, 0.9, 0.65, 0.98).mean() > 0.95   # the floor in front of it is still floor


@pytest.mark.parametrize("slope", [0.5, 1.0, 1.4, 2.0])
def test_the_threshold_follows_the_camera_pitch_instead_of_a_stored_constant(slope):
    # Looking more steeply down makes the floor change faster per row; a fixed threshold fits only one of them.
    horizon = 0.5 if slope > 1.4 else 0.25
    floor = grow_floor(wall(scene(slope=slope, horizon=horizon), y0=0.55, y1=0.80, value=min(0.95, slope * 0.35 + 0.3)), FEET)
    assert region(floor, 0.05, 0.30, horizon + 0.15, 0.97).mean() > 0.9
    assert not region(floor, 0.45, 0.55, 0.60, 0.78).any()


def test_a_gently_curved_floor_stays_connected():
    # A slope that changes (a rise, a dip): the surface is continuous, so it is all one floor.
    floor = grow_floor(scene(slope=0.7, curve=0.5), FEET)
    assert region(floor, 0.1, 0.9, 0.45, 0.98).mean() > 0.95


def test_a_sharp_step_is_a_boundary_not_floor():
    # Conservative on purpose: a curb or stair edge is a depth jump. Whether it is passable is a policy
    # question, so the geometry layer stops there instead of guessing.
    depth = scene()
    depth[:int(0.60 * depth.shape[0])] += 0.30                # everything beyond y=0.6 is suddenly much closer
    floor = grow_floor(depth, FEET)
    assert not region(floor, 0.1, 0.9, 0.3, 0.55).any()


def test_resolution_does_not_change_the_answer():
    big = grow_floor(wall(scene(115, 256)), FEET)
    small = grow_floor(wall(scene(58, 128)), FEET)
    resized = cv2.resize(small.astype(np.uint8), (256, 115), interpolation=cv2.INTER_NEAREST) > 0
    assert (big & resized).sum() / (big | resized).sum() > 0.9


def test_feet_standing_on_an_object_find_no_floor_instead_of_inventing_one():
    depth = wall(scene(), x0=0.35, x1=0.65, y0=0.80, y1=1.0)  # the "feet" sit on a vertical surface
    assert not grow_floor(depth, (0.5, 0.90)).any()


def test_flat_depth_has_no_floor():
    assert not grow_floor(np.full((115, 256), 0.5), FEET).any()


@pytest.mark.parametrize("bad", [np.full((115, 256), np.nan), np.zeros((0, 0)), np.zeros(10)])
def test_unusable_depth_gives_no_floor_and_does_not_raise(bad):
    assert not grow_floor(bad, FEET).any()


def test_depth_is_not_modified():
    depth = wall(scene())
    before = depth.copy()
    grow_floor(depth, FEET)
    assert np.array_equal(depth, before)


def test_the_result_has_the_depth_shape():
    assert grow_floor(scene(58, 128), FEET).shape == (58, 128)
