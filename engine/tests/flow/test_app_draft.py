"""Incomplete application nodes must remain saveable while editing."""

import pytest

from gamepilot.core.flow.flow_model import validate_flow
from gamepilot.core.graph import Graph


@pytest.mark.parametrize("params", [{}, {"operation": "launch", "identifier": ""}, {"operation": "launch", "identifier": "com."}])
def test_app_draft_roundtrips_but_cannot_run(params, tmp_path):
    flow = {"steps": [{"id": "trigger", "type": "manual"}, {"id": "app", "type": "app", "params": params}]}
    assert validate_flow(flow, set(), strict=False)["steps"][1]["params"] == params
    graph = Graph.from_dict(
        {"version": 1, "nodes": [], "edges": [], "recognizers": {}, "flow": flow},
        str(tmp_path), str(tmp_path / "graph.json"),
    )
    assert graph.to_dict()["flow"]["steps"][1]["params"] == params
    with pytest.raises(ValueError, match="第 2 步的「应用」"):
        validate_flow(flow, set(), strict=True)
