"""Parity of the Python forward route planner with the browser planner it replaced (golden fixtures).

``fixtures/forward_route_golden.json`` was generated once from that browser planner. The browser code has
since been removed, so the file is frozen reference data: do not try to regenerate it, and treat a failing
case as a behaviour change to be justified (see KNOWN_IMPROVEMENTS) rather than a fixture to refresh.
"""
from __future__ import annotations

import base64
import itertools
import json
import math
from pathlib import Path
from typing import Any

import numpy as np
import pytest

from gamepilot.nav.forward_route import RouteConfig, plan_forward_route

GOLDEN = json.loads((Path(__file__).parent / "fixtures" / "forward_route_golden.json").read_text(encoding="utf-8"))
CASES = {case["name"]: case for case in GOLDEN["cases"]}
# The browser planner answers "no route" here although a corridor of walkable cells leads to the front: it
# picks its goal from raw ground pixels pulled in a fixed amount, which can land on an unwalkable cell. The
# engine retries with goals taken from the walkable cells. Everything else must match exactly.
KNOWN_IMPROVEMENTS = {"random_scene_5"}


def _plan(case: dict[str, Any]):
    inp = case["input"]
    rgba = np.frombuffer(base64.b64decode(inp["rgba"]), dtype=np.uint8).reshape(inp["maskHeight"], inp["maskWidth"], 4)
    depth = np.frombuffer(base64.b64decode(inp["depth"]), dtype="<f4").astype(np.float32).reshape(
        inp["depthHeight"], inp["depthWidth"])
    cfg = inp["config"]
    config = RouteConfig(
        ground_classes=tuple(cfg["groundClasses"]),
        blocked_classes=tuple(cfg["blockedClasses"]),
        exclusions=tuple(tuple(r) for r in cfg["exclusions"]),
        self_mask=tuple(cfg["selfMask"]) if cfg["selfMask"] else None,
        clearance=cfg["clearance"],
        grid_width=cfg["gridWidth"],
    )
    previous = tuple(inp["previousGoal"]) if inp["previousGoal"] else None
    before = rgba.copy(), depth.copy()
    result = plan_forward_route(rgba, inp["classes"], depth, tuple(inp["anchor"]), config, previous)
    assert np.array_equal(before[0], rgba) and np.array_equal(before[1], depth, equal_nan=True)
    return result


def _length(points: list[Any]) -> float:
    return sum(math.dist(a, b) for a, b in itertools.pairwise(points))


@pytest.mark.parametrize("name", list(CASES))
def test_python_matches_typescript(name: str) -> None:
    expected = CASES[name]["expected"]
    result = _plan(CASES[name])
    if name in KNOWN_IMPROVEMENTS:
        _assert_improvement(result, expected)
        return
    assert result.status == expected["status"]
    assert result.reason == expected["reason"]
    # Safe grid: byte-for-byte identical.
    grid = expected["grid"]
    assert result.grid is not None and grid is not None
    assert result.grid.shape == (grid["height"], grid["width"])
    assert result.grid.astype(np.uint8).tobytes() == base64.b64decode(grid["safe"])
    # Goal.
    if expected["goal"] is None:
        assert result.goal is None
    else:
        assert result.goal is not None
        assert result.goal == pytest.approx(expected["goal"], abs=1e-6)
    # Start connector.
    if expected["startConnector"] is None:
        assert result.start_connector is None
    else:
        assert result.start_connector == pytest.approx([tuple(p) for p in expected["startConnector"]], abs=1e-6)
    # Perspective.
    assert result.perspective is not None and len(result.perspective) == len(result.points)
    assert len(result.perspective) == len(expected["perspective"])
    # Route polyline: endpoints, safety, length (equal-cost paths may tie-break differently).
    points = expected["points"]
    assert bool(result.points) == bool(points)
    if points:
        assert result.points[0] == pytest.approx(points[0], abs=1e-6)
        assert result.points[-1] == pytest.approx(points[-1], abs=1e-6)
        gh, gw = result.grid.shape
        for x, y in result.points:
            cx, cy = min(gw - 1, math.floor(x * gw)), min(gh - 1, math.floor(y * gh))
            connector_leg = result.start_connector is not None and (x, y) in result.start_connector[:1]
            assert result.grid[cy, cx] or connector_leg, (x, y)
        assert _length(result.points) == pytest.approx(_length(points), rel=0.03)


def _on_safe_cell(grid: np.ndarray, point: Any) -> bool:
    gh, gw = grid.shape
    return bool(grid[min(gh - 1, math.floor(point[1] * gh)), min(gw - 1, math.floor(point[0] * gw))])


def _assert_improvement(result: Any, expected: dict[str, Any]) -> None:
    assert expected["status"] == "no_path"                       # the browser really found nothing
    grid = expected["grid"]
    assert result.grid.astype(np.uint8).tobytes() == base64.b64decode(grid["safe"])   # same walkable cells
    assert result.status == "ok" and result.goal is not None and len(result.points) >= 2
    assert _on_safe_cell(result.grid, result.goal)               # the goal is somewhere it can stand
    assert all(_on_safe_cell(result.grid, point) for point in result.points)          # and so is every step
    assert result.points[-1] == pytest.approx(result.goal, abs=1e-6)
    assert result.points[0][1] > result.goal[1]                  # it goes forward (up the screen)


def test_golden_covers_required_scenarios() -> None:
    assert len(CASES) >= 10
    statuses = {case["expected"]["status"] for case in CASES.values()}
    assert {"ok", "blocked", "no_path"} <= statuses
    assert any(case["expected"]["startConnector"] for case in CASES.values())
