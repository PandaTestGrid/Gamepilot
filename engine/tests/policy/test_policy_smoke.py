"""Cross-layer RPC + live synthetic capture smoke (no external device or user data)."""

from __future__ import annotations

import io
import json
import time
from pathlib import Path

from gamepilot.devices.synthetic_test import SyntheticController
from gamepilot.policy import store as policy_store
from gamepilot.project import Project
from gamepilot.rpc.stdio import RpcServer
from gamepilot.session import DeviceSession


def test_saved_policy_runs_via_rpc_and_live_capture(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("GAMEPILOT_WORKSPACE_DIR", str(tmp_path / "workspace"))
    output = io.StringIO()
    server = RpcServer(stdin=io.StringIO(), stdout=output)
    project = Project(root=str(tmp_path / "workflow")).ensure()
    controller = SyntheticController()
    controller.connect()
    events = []

    def emit(method, params):
        if method == "engine.event":
            events.append(params)

    session = DeviceSession("synthetic:policy-smoke", controller, project, emit, fps=30)
    server.sessions.project = project
    server.sessions.sessions[session.device_id] = session
    policy_store.save_policy(
        project.root,
        {
            "version": 1,
            "root": {"id": "smoke_key", "type": "skill", "params": {"action": {"type": "key", "name": "back"}}},
        },
    )

    def call(method, **params):
        output.seek(0)
        output.truncate()
        server.handle_line(json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}))
        payload = json.loads(output.getvalue().splitlines()[-1])
        assert "error" not in payload, payload
        return payload["result"]

    try:
        session.start()
        target = {"deviceId": session.device_id, "workflowRoot": project.root}
        first = call("policy.run.start", **target)
        assert first["running"]
        deadline = time.monotonic() + 3
        while not controller.keys and time.monotonic() < deadline:
            time.sleep(0.01)
        assert controller.keys, "live capture did not drive the saved policy"
        state = call("policy.run.status", **target)
        assert state["runId"] == first["runId"]
        assert "smoke_key" in state["nodes"]
        stopped = call("policy.run.stop", **target)
        assert not stopped["running"]
        assert not stopped["nodes"]
        count = len(controller.keys)
        time.sleep(0.1)
        assert len(controller.keys) == count, "late input after acknowledged stop"
        second = call("policy.run.start", **target)
        assert second["runId"] != first["runId"]
        call("policy.run.stop", **target)
        sequences = [event["seq"] for event in events]
        assert len(sequences) == len(set(sequences)), "restarted runs reuse event identities"
    finally:
        session.stop()
        server.sessions.sessions.clear()
        server.discovery.stop()
