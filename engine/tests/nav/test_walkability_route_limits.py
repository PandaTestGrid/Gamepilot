"""Planning must never publish a route the execution parser cannot accept."""
import numpy as np
import pytest

from gamepilot.nav import walkability, walkability_route


def test_planner_rejects_routes_exceeding_execution_point_limit(monkeypatch):
    snapshot = walkability.Snapshot(np.full((3, 2001), 2, np.uint8), np.zeros((3, 2001), bool), 1)
    monkeypatch.setattr(walkability, "load", lambda *_args, **_kwargs: snapshot)
    waypoints = [[0 if index % 2 == 0 else 2000, 1] for index in range(64)]
    with pytest.raises(ValueError, match=r"20000.*分段"):
        walkability_route.plan("test", {"waypoints": waypoints})


@pytest.mark.parametrize("count", [20000, 20001])
def test_follow_preflight_matches_execution_route_limit(monkeypatch, count):
    snapshot = walkability.Snapshot(np.full((3, 3), 2, np.uint8), np.zeros((3, 3), bool), 1)
    monkeypatch.setattr(walkability, "load", lambda *_args, **_kwargs: snapshot)
    params = {"maskRevision": 1, "route": [[1, 1]] * count}
    if count == 20000:
        assert walkability_route.validate_follow("test", params) == 1
    else:
        with pytest.raises(ValueError, match="20000"):
            walkability_route.validate_follow("test", params)
