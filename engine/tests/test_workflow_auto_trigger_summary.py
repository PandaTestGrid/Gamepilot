"""Configured auto-trigger summaries: filesystem and device-free JSON-RPC coverage."""

from __future__ import annotations

import io
import json
from pathlib import Path
from typing import Any

import pytest

from gamepilot import config, library
from gamepilot.core.graph import Graph
from gamepilot.rpc.stdio import RpcServer


@pytest.mark.parametrize("kind", ["schedule", "interval"])
@pytest.mark.parametrize("auto", [None, True, False])
@pytest.mark.parametrize("disabled", [False, True])
def test_listing_reports_only_enabled_auto_trigger(
    tmp_path: Path, kind: str, auto: bool | None, disabled: bool
) -> None:
    root = library.create_workflow(str(tmp_path), "flow")
    graph = Graph.load_workflow(root)
    params: dict[str, Any] = {"at": "09:00"} if kind == "schedule" else {"every": 5}
    if auto is not None:
        params["auto"] = auto
    graph.flow = {"steps": [{"id": "trigger", "type": kind, "params": params, "disabled": disabled}]}
    graph.save(str(Path(root) / library.GRAPH_FILE))

    item = library.list_workflows(str(tmp_path))[0]

    # Trigger-only flows still advertise configuration; this is not runtime eligibility.
    assert item["trigger"] == {"type": kind, "params": params}
    if auto is not False and not disabled:
        assert item["autoTrigger"] == kind
    else:
        assert "autoTrigger" not in item


@pytest.mark.parametrize("workflow_type", ["policy", "jev"])
def test_non_flow_listing_omits_auto_trigger(tmp_path: Path, workflow_type: str) -> None:
    library.create_workflow(str(tmp_path), "other", workflow_type)
    assert "autoTrigger" not in library.list_workflows(str(tmp_path))[0]


@pytest.mark.parametrize(
    "steps",
    [
        [],
        [{"id": "trigger", "type": "manual", "params": {}}],
        [{"type": "delay"}, {"type": "schedule", "params": {"at": "09:00"}}],
    ],
)
def test_summary_only_inspects_first_step(steps: list[dict[str, Any]]) -> None:
    graph = Graph.empty("", path="")
    graph.workflow_type = "flow"
    graph.flow = {"steps": steps}
    assert library._auto_trigger_of(graph) is None


def test_unreadable_workflow_omits_auto_trigger(tmp_path: Path) -> None:
    root = Path(library.create_workflow(str(tmp_path), "broken"))
    (root / library.GRAPH_FILE).write_text("not json", encoding="utf-8")
    item = library.list_workflows(str(tmp_path))[0]
    assert "error" in item
    assert "autoTrigger" not in item


def _call(server: RpcServer, out: io.StringIO, method: str, params: dict[str, Any] | None = None) -> dict[str, Any]:
    out.seek(0)
    out.truncate(0)
    server.handle_line(json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": params or {}}))
    response = json.loads(out.getvalue().splitlines()[-1])
    assert "error" not in response, response
    return response["result"]


def test_graph_save_refreshes_persisted_workspace_summary_without_device(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv(config.CONFIG_DIR_ENV, str(tmp_path / "config"))
    monkeypatch.delenv(config.WORKSPACE_DIR_ENV, raising=False)
    monkeypatch.delenv("GAMEPILOT_PROJECT_DIR", raising=False)
    out = io.StringIO()
    server = RpcServer(io.StringIO(), out)
    workspace_root = tmp_path / "workspace"
    _call(server, out, "workspace.add", {"dir": str(workspace_root)})
    created = _call(server, out, "workflow.create", {"name": "flow"})
    assert created["items"][0]["autoTrigger"] == "schedule"
    graph = _call(server, out, "graph.get")

    for kind, params, disabled, expected in [
        ("interval", {"every": 2, "unit": "minutes"}, False, "interval"),
        ("interval", {"every": 2, "auto": False}, False, None),
        ("schedule", {"at": "10:00", "auto": True}, False, "schedule"),
        ("schedule", {"at": "10:00"}, True, None),
        ("manual", {}, False, None),
    ]:
        graph["flow"] = {
            "steps": [{"id": "trigger", "type": kind, "params": params, "disabled": disabled}]
        }
        _call(server, out, "graph.save", {"graph": graph})
        tree = _call(server, out, "workspace.tree")
        item = tree["workflows"][0]
        disk_item = library.list_workflows(str(workspace_root))[0]
        assert item == disk_item
        if expected is None:
            assert "autoTrigger" not in item
        else:
            assert item["autoTrigger"] == expected

    assert not server.sessions.sessions, "Summary refresh must not connect or operate devices"
