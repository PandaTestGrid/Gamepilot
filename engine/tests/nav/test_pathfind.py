"""A* 路径规划：直线、绕墙、墙角不穿、吸附、不可达、多路点串联。"""

from __future__ import annotations

import numpy as np
import pytest

from gamepilot.nav.pathfind import Cell, PathNotFoundError, astar, plan_route


def _open(width: int = 20, height: int = 20) -> np.ndarray:
    return np.ones((height, width), dtype=bool)


def test_straight_line_on_open_grid() -> None:
    route = astar(_open(), Cell(0, 5), Cell(9, 5))
    assert route[0] == Cell(0, 5)
    assert route[-1] == Cell(9, 5)
    assert all(cell.y == 5 for cell in route)
    assert len(route) == 10


def test_same_point_returns_single_cell() -> None:
    assert astar(_open(), Cell(3, 3), Cell(3, 3)) == [Cell(3, 3)]


def test_routes_around_a_wall() -> None:
    grid = _open()
    grid[:15, 10] = False  # 竖墙，留出下方缺口
    route = astar(grid, Cell(2, 2), Cell(18, 2))
    assert all(grid[cell.y, cell.x] for cell in route)
    assert any(cell.y >= 15 for cell in route)
    assert route[-1] == Cell(18, 2)


def test_diagonal_cannot_cut_wall_corner() -> None:
    grid = np.zeros((5, 5), dtype=bool)
    # 只有两个对角格可走，中间的墙角不能穿
    grid[1, 1] = True
    grid[2, 2] = True
    with pytest.raises(PathNotFoundError):
        astar(grid, Cell(1, 1), Cell(2, 2))


def test_unreachable_goal_raises() -> None:
    grid = _open(10, 10)
    grid[:, 5] = False
    with pytest.raises(PathNotFoundError):
        astar(grid, Cell(1, 1), Cell(8, 8))


def test_point_inside_wall_snaps_to_nearest_walkable() -> None:
    grid = _open()
    grid[5, 5] = False
    route = astar(grid, Cell(5, 5), Cell(15, 15))
    assert route[0] != Cell(5, 5)
    assert grid[route[0].y, route[0].x]


def test_point_far_inside_wall_is_rejected() -> None:
    grid = np.zeros((30, 30), dtype=bool)
    grid[0, 0] = True
    with pytest.raises(PathNotFoundError):
        astar(grid, Cell(20, 20), Cell(0, 0), snap_radius=3)


def test_point_outside_map_is_rejected() -> None:
    with pytest.raises(PathNotFoundError):
        astar(_open(), Cell(-1, 0), Cell(3, 3))


def test_plan_route_chains_segments_without_duplicates() -> None:
    route = plan_route(_open(), [Cell(0, 0), Cell(4, 0), Cell(4, 4)])
    assert route[0] == Cell(0, 0)
    assert route[-1] == Cell(4, 4)
    assert len(route) == len(set((cell.x, cell.y) for cell in route))


def test_plan_route_needs_two_points() -> None:
    with pytest.raises(ValueError):
        plan_route(_open(), [Cell(0, 0)])


def test_expansion_limit_stops_search() -> None:
    with pytest.raises(PathNotFoundError):
        astar(_open(200, 200), Cell(0, 0), Cell(199, 199), max_expansions=50)
