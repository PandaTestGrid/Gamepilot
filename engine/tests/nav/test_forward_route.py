"""Focused unit tests of the forward route planner (independent of the TS golden fixtures)."""
from __future__ import annotations

import itertools
import math
import time
from dataclasses import replace

import numpy as np
import pytest

from gamepilot.nav.forward_route import (
    RouteConfig,
    RouteResult,
    plan_forward_route,
    prepare_grid,
    repair_ground_holes,
    smooth_route,
)

ROAD = (40, 220, 40, 255)
CLASSES = [{"label": "road", "color": "#28dc28"}]
CONFIG = RouteConfig(ground_classes=("road",), clearance=0.0)


def scene(width: int = 80, height: int = 80, right: int | None = None, depth_value: float = 0.5):
    """Road covering x in [12, right) and y >= 12 of an 80x80-style mask (scaled for other sizes)."""
    rgba = np.zeros((height, width, 4), np.uint8)
    rgba[int(height * 0.15):, int(width * 0.15):int(width * (right or 68) / 80)] = ROAD
    depth = np.full((height, width), depth_value, np.float32)
    return rgba, depth


def plan(rgba, depth, config=CONFIG, anchor=(0.5, 1.0), previous=None, classes=CLASSES):
    return plan_forward_route(rgba, classes, depth, anchor, config, previous)


def test_open_road_goes_forward_along_the_centre() -> None:
    rgba, depth = scene()
    result = plan(rgba, depth)
    assert result.status == "ok" and result.reason == ""
    assert result.points[0][1] > 0.9 and result.points[-1][1] < 0.2
    assert result.goal is not None and result.goal[0] == pytest.approx(0.5, abs=1e-6)
    assert result.perspective is not None and len(result.perspective) == len(result.points)
    assert result.grid is not None and result.grid.dtype == bool and result.grid.shape == (80, 80)


def test_route_goes_around_a_central_obstacle() -> None:
    rgba, depth = scene()
    rgba[35:55, 33:47] = 0
    result = plan(rgba, depth)
    assert result.status == "ok"
    assert any(0.44 < y < 0.68 and (x < 0.42 or x > 0.58) for x, y in result.points)
    assert not any(0.4125 < x < 0.5875 and 0.4375 < y < 0.6875 for x, y in result.points)


@pytest.mark.parametrize("edge", [64, 66, 68, 70])
def test_goal_stays_at_the_screen_centre_when_the_road_edge_changes(edge: int) -> None:
    rgba, depth = scene(right=edge)
    goal = plan(rgba, depth).goal
    reference = plan(*scene(right=64)).goal
    assert goal is not None and reference is not None
    assert goal[0] == pytest.approx(0.5, abs=0.01)
    assert goal[1] == pytest.approx(reference[1])


def test_goal_moves_to_the_road_when_the_centre_is_off_the_road() -> None:
    rgba, depth = scene(right=40)
    goal = plan(rgba, depth, anchor=(0.2, 1.0)).goal
    assert goal is not None and 0.45 < goal[0] <= 0.5


def test_hysteresis_keeps_a_nearby_previous_goal_and_drops_a_far_one() -> None:
    rgba, depth = scene(right=68)
    fresh = plan(rgba, depth).goal
    assert fresh is not None
    near = (0.5, fresh[1] + 0.035)
    kept = plan(rgba, depth, previous=near).goal
    assert kept is not None and kept[1] == pytest.approx(near[1], abs=1e-3)
    moved = plan(rgba, depth, previous=(0.5, fresh[1] + 0.25)).goal
    assert moved is not None and moved[1] == pytest.approx(fresh[1], abs=1e-3)


def test_previous_goal_off_the_road_is_ignored() -> None:
    rgba, depth = scene(right=68)
    fresh = plan(rgba, depth).goal
    result = plan(rgba, depth, previous=(0.9, 0.5))
    assert result.status == "ok" and result.goal is not None and fresh is not None
    assert result.goal[1] == pytest.approx(fresh[1], abs=1e-3)


def test_no_ground_and_no_path_statuses() -> None:
    rgba, depth = scene()
    none = plan(rgba, depth, config=RouteConfig(ground_classes=()))
    assert none.status == "blocked" and none.points == [] and none.grid is not None and not none.grid.any()
    assert none.reason == "请配置匹配分割类别的可通行用途"
    rgba[60:75, :] = 0
    sealed = plan(rgba, depth)
    assert sealed.status in {"blocked", "no_path"} and sealed.points == []
    rgba, depth = scene()
    rgba[40:70, 12:68] = 0
    assert plan(rgba, depth).status == "no_path"


def test_shared_colour_between_classes_is_unsafe() -> None:
    rgba, depth = scene()
    classes = [{"label": "road", "color": "#28dc28"}, {"label": "grass", "color": "#28dc28"}]
    config = RouteConfig(ground_classes=("road", "grass"), clearance=0.0)
    grid = prepare_grid(rgba, classes, depth, config)
    assert not isinstance(grid, RouteResult) and not grid.safe.any()
    assert prepare_grid(rgba, CLASSES, depth, config).safe.any()  # type: ignore[union-attr]


def test_blocked_labels_and_alpha_are_unsafe() -> None:
    rgba, depth = scene()
    grid = prepare_grid(rgba, CLASSES, depth, RouteConfig(ground_classes=("road",), blocked_classes=("Road ",), clearance=0.0))
    assert isinstance(grid, RouteResult) is False and not grid.safe.any()  # type: ignore[union-attr]
    rgba[:, :, 3] = 254
    assert not prepare_grid(rgba, CLASSES, depth, CONFIG).safe.any()  # type: ignore[union-attr]


def test_depth_discontinuity_and_nan_cells_are_unsafe() -> None:
    rgba, depth = scene()
    depth[40:50, 30:50] = 0.95
    depth[20, 20] = np.nan
    grid = prepare_grid(rgba, CLASSES, depth, CONFIG)
    assert not isinstance(grid, RouteResult)
    assert not grid.safe[40:50, 30:50].all() and not grid.safe[20, 20]
    assert grid.safe[70, 20]


def test_self_mask_person_pixels_replace_the_ellipse_and_ground_is_restored_between_sides() -> None:
    rgba, depth = scene()
    rgba[62:80, 36:44] = (0, 0, 255, 255)
    classes = [*CLASSES, {"label": "person", "color": "#0000ff"}]
    config = replace(CONFIG, blocked_classes=("person",), self_mask=(0.43, 0.7, 0.57, 1.0))
    result = plan(rgba, depth, config=config, anchor=(0.5, 0.97), classes=classes)
    assert result.status == "ok" and result.start_connector is None
    assert result.grid is not None and result.grid[70, 38:42].all()


def test_blocked_start_inside_the_self_mask_uses_a_short_connector() -> None:
    rgba, depth = scene(100, 100)
    depth[70:, 50:] += 0.14  # different depth on both sides: nothing is restored under the mask
    config = replace(RouteConfig(ground_classes=("road",), grid_width=100), self_mask=(0.46, 0.72, 0.54, 1.0))
    result = plan(rgba, depth, config=config, anchor=(0.5, 0.9))
    assert result.status == "ok" and result.start_connector is not None and len(result.start_connector) == 2
    assert result.points[:2] == result.start_connector
    assert "自身占位推测" in result.reason
    assert result.grid is not None and not result.grid[88:92, 49:51].any()  # original grid untouched


def test_hole_repair_fills_small_enclosed_unknown_patch_without_mutating() -> None:
    rgba = np.zeros((100, 100, 4), np.uint8)
    rgba[:] = ROAD
    rgba[80, 50] = 0
    depth = np.full((100, 100), 0.5, np.float32)
    original = rgba.copy()
    fixed = repair_ground_holes(rgba, CLASSES, depth, ("road",), ())
    assert fixed is not rgba and fixed[80, 50, 3] == 255 and rgba[80, 50, 3] == 0
    assert np.array_equal(rgba, original)
    assert repair_ground_holes(rgba, CLASSES, depth, ("road",), ((0.49, 0.79, 0.52, 0.82),)) is rgba
    depth[80, 50] = 0.9
    assert repair_ground_holes(rgba, CLASSES, depth, ("road",), ()) is rgba
    depth[80, 50] = 0.5
    rgba[80, 51] = (255, 0, 0, 255)
    assert repair_ground_holes(rgba, CLASSES, depth, ("road",), ()) is rgba
    big = np.full((100, 100, 4), ROAD, np.uint8)
    big[75:85, 45:55] = 0
    assert repair_ground_holes(big, CLASSES, depth, ("road",), ()) is big


def test_inputs_are_never_mutated() -> None:
    rgba, depth = scene()
    rgba[30:34, 40:44] = 0
    depth[10, 10] = np.nan
    config = replace(CONFIG, exclusions=((0.1, 0.1, 0.2, 0.2),), self_mask=(0.45, 0.8, 0.55, 1.0))
    classes = [dict(c) for c in CLASSES]
    snapshot = (rgba.copy(), depth.copy(), [dict(c) for c in classes])
    plan(rgba, depth, config=config, classes=classes)
    assert np.array_equal(rgba, snapshot[0]) and np.array_equal(depth, snapshot[1], equal_nan=True)
    assert classes == snapshot[2]


@pytest.mark.parametrize(
    "mutate",
    [
        lambda a: {**a, "rgba": a["rgba"].astype(np.float32)},
        lambda a: {**a, "rgba": a["rgba"][:, :, :3]},
        lambda a: {**a, "rgba": a["rgba"].ravel()},
        lambda a: {**a, "depth": a["depth"].astype(np.float64)},
        lambda a: {**a, "depth": a["depth"].ravel()},
        lambda a: {**a, "depth": np.zeros((0, 4), np.float32)},
        lambda a: {**a, "classes": "road"},
        lambda a: {**a, "classes": [{"color": "#28dc28"}]},
        lambda a: {**a, "classes": [{"label": 3}]},
        lambda a: {**a, "anchor": (math.nan, 1.0)},
        lambda a: {**a, "anchor": (0.5, 1.5)},
        lambda a: {**a, "previous_goal": (math.inf, 0.5)},
        lambda a: {**a, "config": replace(CONFIG, clearance=math.nan)},
        lambda a: {**a, "config": replace(CONFIG, clearance=-0.1)},
        lambda a: {**a, "config": replace(CONFIG, grid_width=math.inf)},
        lambda a: {**a, "config": replace(CONFIG, exclusions=((0.5, 0.5, 0.4, 0.6),))},
        lambda a: {**a, "config": replace(CONFIG, exclusions=((0.1, 0.1, 0.2),))},
        lambda a: {**a, "config": replace(CONFIG, exclusions=((0.0, 0.0, 1.5, 0.5),))},
        lambda a: {**a, "config": replace(CONFIG, exclusions=((0.0, 0.0, 0.1, 0.1),) * 1025)},
        lambda a: {**a, "config": replace(CONFIG, ground_classes=("road", 3))},
        lambda a: {**a, "config": replace(CONFIG, self_mask=(0.1, 0.2))},
        lambda a: {**a, "config": None},
    ],
)
def test_invalid_inputs_return_invalid_instead_of_raising(mutate) -> None:
    rgba, depth = scene()
    args = {"rgba": rgba, "classes": CLASSES, "depth": depth, "anchor": (0.5, 1.0), "config": CONFIG, "previous_goal": None}
    result = plan_forward_route(**mutate(args))
    assert result.status == "invalid" and result.points == [] and result.reason


def test_lower_level_pieces_report_invalid_input() -> None:
    rgba, depth = scene()
    assert plan(rgba[:, :, :3], depth, anchor=(0.5, 1.0)).status == "invalid"
    assert prepare_grid(rgba, CLASSES, depth, replace(CONFIG, clearance=2.0)).status == "invalid"  # type: ignore[union-attr]
    grid = prepare_grid(rgba, CLASSES, depth, CONFIG)
    assert not isinstance(grid, RouteResult)
    assert smooth_route(grid, [(0.5, 0.9), (0.5, 0.8)]) == [(0.5, 0.9), (0.5, 0.8)]


def test_smoothing_straightens_the_staircase() -> None:
    rgba, depth = scene()
    rgba[35:55, 33:47] = 0
    result = plan(rgba, depth)
    assert result.status == "ok" and len(result.points) < 40
    # Smoothed routes are re-sampled at a fixed spacing.
    assert all(math.dist(a, b) <= 0.0401 for a, b in itertools.pairwise(result.points))


def test_timing_640x360_mask_256x144_depth() -> None:
    rng = np.random.default_rng(3)
    rgba = np.zeros((360, 640, 4), np.uint8)
    for y in range(40, 360):
        half = int(60 + 0.45 * y)
        rgba[y, 320 - half:320 + half] = ROAD
    rgba[150:230, 250:330] = 0
    rgba[rng.integers(40, 360, 400), rng.integers(100, 540, 400)] = 0
    depth = (0.15 + 0.7 * np.linspace(0, 1, 144, dtype=np.float32))[:, None].repeat(256, axis=1).copy()
    config = RouteConfig(ground_classes=("road",), self_mask=(0.44, 0.76, 0.56, 1.0))
    plan_forward_route(rgba, CLASSES, depth, (0.5, 0.97), config)  # warm-up
    samples = []
    for _ in range(5):
        started = time.perf_counter()
        result = plan_forward_route(rgba, CLASSES, depth, (0.5, 0.97), config)
        samples.append(time.perf_counter() - started)
    print(f"plan_forward_route 640x360 + 256x144: best {min(samples) * 1000:.1f} ms, median {sorted(samples)[2] * 1000:.1f} ms")
    assert result.status == "ok"
    assert min(samples) < 1.0
