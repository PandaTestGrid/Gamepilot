"""`jev.*` RPC 端到端：真实 `RpcServer` 注册 + jev.json 往返 + 运行转发。

验的是**接入现有 RPC 注册**后的行为（`rpc/session.py` 聚合里挂了 `jev.register`），
少挂一行这组测试会直接报 not found。运行转发用 fake session / fake JevRuntime 桩，
不连设备、不发 HTTP。
"""

from __future__ import annotations

import io
import json
import os
import threading
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast

from gamepilot import workflow_files
from gamepilot.jev.client import JevClient
from gamepilot.project import Project
from gamepilot.rpc.stdio import RpcServer

JEV_METHODS = (
    "jev.get",
    "jev.save",
    "jev.test",
    "jev.run.start",
    "jev.run.stop",
    "jev.run.status",
)


def _make_server(base: Path) -> tuple[RpcServer, io.StringIO]:
    """隔离配置目录的服务端；构造期间不读开发机上的真实工作区。"""
    out = io.StringIO()
    keys = ("GAMEPILOT_CONFIG_DIR", "GAMEPILOT_WORKSPACE_DIR", "GAMEPILOT_PROJECT_DIR")
    previous = {key: os.environ.get(key) for key in keys}
    os.environ["GAMEPILOT_CONFIG_DIR"] = str(base / ".config")
    os.environ["GAMEPILOT_WORKSPACE_DIR"] = str(base / ".workspaces")
    os.environ.pop("GAMEPILOT_PROJECT_DIR", None)
    try:
        server = RpcServer(io.StringIO(), out)
    finally:
        for key, value in previous.items():
            if value is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = value
    return server, out


def _call(
    server: RpcServer,
    out: io.StringIO,
    method: str,
    params: dict[str, Any],
    *,
    rpc_id: int = 1,
) -> dict[str, Any]:
    out.seek(0)
    out.truncate(0)
    server.handle_line(json.dumps({"jsonrpc": "2.0", "id": rpc_id, "method": method, "params": params}))
    for line in out.getvalue().splitlines():
        message: dict[str, Any] = json.loads(line)
        if message.get("id") == rpc_id:
            return message
    raise AssertionError(f"没有收到 {method} 的响应: {out.getvalue()!r}")


def _valid_automation() -> dict[str, Any]:
    return {
        "version": 1,
        "goal": "  测试 Jev  ",
        "recognizers": ["enemy"],
        "intervalMs": 800,
        "confidence": 0.55,
        "maxSteps": 10,
        "actions": [
            {"id": "hit", "label": "攻击", "kind": "tap", "target": {"kind": "fixed-point", "x": 0.5, "y": 0.5}}
        ],
        "questions": [{"id": "danger", "type": "noul", "instructions": "危险吗？"}],
        "stop": {"questionId": "danger", "threshold": 0.8},
    }


def _workflow(tmp_path: Path, name: str) -> Path:
    directory = tmp_path / name
    directory.mkdir()
    return directory


class FakeJev:
    """记录 run.* 转发参数的 JevRuntime 桩。"""

    def __init__(self) -> None:
        self.started: list[dict[str, Any]] = []
        self.stopped: list[dict[str, Any]] = []
        self.current: dict[str, Any] | None = None
        self.start_error: str | None = None

    def start(self, root: str, automation: dict[str, Any], client: Any) -> dict[str, Any]:
        if self.start_error is not None:
            raise RuntimeError(self.start_error)
        self.started.append({"root": root, "automation": automation, "client": client})
        self.current = {
            "running": True,
            "workflowRoot": root,
            "runId": "run-1",
            "status": "running",
            "step": 0,
            "error": None,
        }
        return dict(self.current)

    def stop(self, root: str | None = None, *, run_id: str | None = None) -> dict[str, Any]:
        self.stopped.append({"root": root, "runId": run_id})
        self.current = {
            "running": False,
            "workflowRoot": root or "",
            "runId": "run-1",
            "status": "stopped",
            "step": 1,
            "error": None,
        }
        return dict(self.current)

    def status(self, root: str | None = None) -> dict[str, Any]:
        if self.current is None:
            return {
                "running": False,
                "workflowRoot": root or "",
                "runId": None,
                "status": "idle",
                "step": 0,
                "error": None,
            }
        return dict(self.current)


class FakeSession:
    def __init__(self, root: Path) -> None:
        self.project = Project(root=str(root))
        self._lifecycle_lock = threading.RLock()
        self.jev = FakeJev()
        self.policy = SimpleNamespace(active=False)

    def _root_key(self, root: str | None) -> str:
        return (root or "").strip()


def _attach_session(server: RpcServer, device_id: str, root: Path) -> FakeSession:
    session = FakeSession(root)
    sessions = cast("dict[str, Any]", server.sessions.sessions)
    sessions[device_id] = session
    return session


# --------------------------------------------------------------------------- #
# 注册 / 读写
# --------------------------------------------------------------------------- #


def test_jev_methods_are_registered(tmp_path: Path) -> None:
    server, _out = _make_server(tmp_path)
    for method in JEV_METHODS:
        assert method in server._handlers, method


def test_get_without_project_returns_empty_state(tmp_path: Path) -> None:
    server, out = _make_server(tmp_path)
    assert not server.sessions.project.root
    response = _call(server, out, "jev.get", {})
    assert "error" not in response, response
    assert response["result"] == {"exists": False, "path": "", "automation": None}

    failed = _call(server, out, "jev.save", {"automation": _valid_automation()})
    assert "error" in failed
    assert "还没有选择脚本" in failed["error"]["message"]


def test_save_then_get_round_trip(tmp_path: Path) -> None:
    server, out = _make_server(tmp_path)
    project = _workflow(tmp_path, "wf")
    server.sessions.use_project(str(project))

    saved = _call(server, out, "jev.save", {"automation": _valid_automation()})
    assert "error" not in saved, saved
    result = saved["result"]
    assert result["ok"] is True
    assert result["path"] == str(project / "jev.json")
    assert result["automation"]["goal"] == "测试 Jev"
    assert result["automation"]["actions"][0]["target"] == {"kind": "fixed-point", "x": 0.5, "y": 0.5}
    on_disk = json.loads((project / "jev.json").read_text(encoding="utf-8"))
    assert on_disk == result["automation"]

    fetched = _call(server, out, "jev.get", {})
    assert "error" not in fetched, fetched
    assert fetched["result"]["exists"] is True
    assert fetched["result"]["path"] == str(project / "jev.json")
    assert fetched["result"]["automation"] == result["automation"]


def test_save_rejects_invalid_and_keeps_previous_file(tmp_path: Path) -> None:
    server, out = _make_server(tmp_path)
    project = _workflow(tmp_path, "wf")
    server.sessions.use_project(str(project))
    first = _call(server, out, "jev.save", {"automation": _valid_automation()})
    assert "error" not in first
    before = (project / "jev.json").read_bytes()

    broken = _valid_automation()
    broken["version"] = 2
    failed = _call(server, out, "jev.save", {"automation": broken})
    assert "error" in failed
    assert "校验失败" in failed["error"]["message"]
    assert (project / "jev.json").read_bytes() == before


def test_save_does_not_touch_graph_json(tmp_path: Path) -> None:
    server, out = _make_server(tmp_path)
    project = _workflow(tmp_path, "wf")
    server.sessions.use_project(str(project))
    graph = project / "graph.json"
    graph.write_text('{"nodes": [], "edges": []}', encoding="utf-8")
    before = graph.read_bytes()
    saved = _call(server, out, "jev.save", {"automation": _valid_automation()})
    assert "error" not in saved, saved
    assert graph.read_bytes() == before


def test_get_surfaces_broken_file_instead_of_empty_automation(tmp_path: Path) -> None:
    server, out = _make_server(tmp_path)
    project = _workflow(tmp_path, "wf")
    server.sessions.use_project(str(project))
    (project / "jev.json").write_text("{broken", encoding="utf-8")
    response = _call(server, out, "jev.get", {})
    assert "error" in response
    assert "不是合法 JSON" in response["error"]["message"]


def test_device_scope_uses_connected_workflow(tmp_path: Path) -> None:
    server, out = _make_server(tmp_path)
    current = _workflow(tmp_path, "current")
    other = _workflow(tmp_path, "other")
    server.sessions.use_project(str(current))
    _attach_session(server, "android:stub", other)

    saved = _call(server, out, "jev.save", {"deviceId": "android:stub", "automation": _valid_automation()})
    assert "error" not in saved, saved
    assert saved["result"]["path"] == str(other / "jev.json")
    assert not (current / "jev.json").exists()

    scoped = _call(server, out, "jev.get", {"deviceId": "android:stub"})
    assert scoped["result"]["exists"] is True
    current_scope = _call(server, out, "jev.get", {})
    assert current_scope["result"]["exists"] is False
    fallback = _call(server, out, "jev.get", {"deviceId": "offline-device"})
    assert fallback["result"]["exists"] is False


def test_save_and_get_can_target_an_explicit_workflow_root(tmp_path: Path) -> None:
    """切目录后迟到的保存要写明目标 root，不能写到新的当前工作流里。"""
    server, out = _make_server(tmp_path)
    current = _workflow(tmp_path, "current")
    other = _workflow(tmp_path, "other")
    workflow_files.write_manifest(
        str(other), {"version": 2, "type": "jev", "defaults": {}, "recognizers": {}, "variables": {}}
    )
    server.sessions.use_project(str(current))

    saved = _call(server, out, "jev.save", {"automation": _valid_automation(), "workflowRoot": str(other)})
    assert "error" not in saved, saved
    assert saved["result"]["path"] == str(other / "jev.json")
    assert not (current / "jev.json").exists(), "不能写到当前工作流"

    fetched = _call(server, out, "jev.get", {"workflowRoot": str(other)})
    assert fetched["result"]["exists"] is True

    missing = _workflow(tmp_path, "missing")
    failed = _call(server, out, "jev.save", {"automation": _valid_automation(), "workflowRoot": str(missing)})
    assert "工作流目录不存在" in failed["error"]["message"]


def test_save_requires_automation_object(tmp_path: Path) -> None:
    server, out = _make_server(tmp_path)
    project = _workflow(tmp_path, "wf")
    server.sessions.use_project(str(project))
    response = _call(server, out, "jev.save", {"automation": "nope"})
    assert "error" in response
    assert "缺少 automation 参数" in response["error"]["message"]
    assert not (project / "jev.json").exists()


# --------------------------------------------------------------------------- #
# 连通性测试
# --------------------------------------------------------------------------- #


def test_test_forwards_provider_and_returns_usage(tmp_path: Path, monkeypatch: Any) -> None:
    server, out = _make_server(tmp_path)
    captured: dict[str, Any] = {}

    def fake_test_provider(provider: dict[str, Any]) -> dict[str, Any]:
        captured.update(provider)
        return {"ok": True, "model": "jev-real", "inputTokens": 12, "outputTokens": 4}

    monkeypatch.setattr("gamepilot.rpc.jev.test_provider", fake_test_provider)
    provider = {"baseUrl": "https://example.test/v1", "model": "jev-real", "apiKey": "top-secret"}
    response = _call(server, out, "jev.test", {"provider": provider})
    assert "error" not in response, response
    assert response["result"] == {"ok": True, "model": "jev-real", "inputTokens": 12, "outputTokens": 4}
    assert captured == provider
    assert "top-secret" not in json.dumps(response)


def test_test_requires_provider(tmp_path: Path) -> None:
    server, out = _make_server(tmp_path)
    response = _call(server, out, "jev.test", {})
    assert "error" in response
    assert "缺少 provider 参数" in response["error"]["message"]


# --------------------------------------------------------------------------- #
# 运行（设备级）
# --------------------------------------------------------------------------- #


def test_run_start_loads_saved_jev_and_reports_status(tmp_path: Path) -> None:
    server, out = _make_server(tmp_path)
    project = _workflow(tmp_path, "wf")
    server.sessions.use_project(str(project))
    session = _attach_session(server, "android:stub", project)
    assert "error" not in _call(server, out, "jev.save", {"automation": _valid_automation()})

    provider = {"baseUrl": "https://example.test/v1", "model": "jev-model", "apiKey": "run-secret"}
    started = _call(
        server,
        out,
        "jev.run.start",
        {"deviceId": "android:stub", "workflowRoot": str(project), "provider": provider},
    )
    assert "error" not in started, started
    assert started["result"]["running"] is True
    assert started["result"]["runId"] == "run-1"
    assert "run-secret" not in json.dumps(started)

    assert len(session.jev.started) == 1
    forwarded = session.jev.started[0]
    assert forwarded["root"] == str(project)
    assert forwarded["automation"]["goal"] == "测试 Jev"
    assert isinstance(forwarded["client"], JevClient)
    assert forwarded["client"].base_url == "https://example.test/v1"
    assert forwarded["client"].model == "jev-model"

    status = _call(server, out, "jev.run.status", {"deviceId": "android:stub"})
    assert "error" not in status, status
    assert status["result"]["status"] == "running"

    stopped = _call(server, out, "jev.run.stop", {"deviceId": "android:stub", "runId": "run-1"})
    assert "error" not in stopped, stopped
    assert stopped["result"]["status"] == "stopped"
    assert session.jev.stopped == [{"root": None, "runId": "run-1"}]

    idle = _call(server, out, "jev.run.status", {"deviceId": "android:stub"})
    assert idle["result"]["running"] is False


def test_run_start_requires_saved_jev(tmp_path: Path) -> None:
    server, out = _make_server(tmp_path)
    project = _workflow(tmp_path, "wf")
    server.sessions.use_project(str(project))
    _attach_session(server, "android:stub", project)
    provider = {"baseUrl": "https://example.test/v1", "model": "m", "apiKey": "k"}
    response = _call(
        server,
        out,
        "jev.run.start",
        {"deviceId": "android:stub", "workflowRoot": str(project), "provider": provider},
    )
    assert "error" in response
    assert "还没有 Jev 自动化" in response["error"]["message"]


def test_run_start_requires_provider_and_connected_device(tmp_path: Path) -> None:
    server, out = _make_server(tmp_path)
    project = _workflow(tmp_path, "wf")
    server.sessions.use_project(str(project))
    _attach_session(server, "android:stub", project)
    assert "error" not in _call(server, out, "jev.save", {"automation": _valid_automation()})

    no_provider = _call(server, out, "jev.run.start", {"deviceId": "android:stub"})
    assert "error" in no_provider
    assert "缺少 provider 参数" in no_provider["error"]["message"]

    missing_device = _call(server, out, "jev.run.start", {"deviceId": "nope", "provider": {"model": "m"}})
    assert "error" in missing_device
    assert "设备未连接" in missing_device["error"]["message"]


def test_run_start_propagates_mutual_exclusion_error(tmp_path: Path) -> None:
    server, out = _make_server(tmp_path)
    project = _workflow(tmp_path, "wf")
    server.sessions.use_project(str(project))
    session = _attach_session(server, "android:stub", project)
    assert "error" not in _call(server, out, "jev.save", {"automation": _valid_automation()})
    session.jev.start_error = "已有工作流在运行，请先停止"
    provider = {"baseUrl": "https://example.test/v1", "model": "m", "apiKey": "k"}
    response = _call(
        server,
        out,
        "jev.run.start",
        {"deviceId": "android:stub", "workflowRoot": str(project), "provider": provider},
    )
    assert "error" in response
    assert "已有工作流在运行" in response["error"]["message"]


def test_run_stop_without_run_id_and_status_requires_device(tmp_path: Path) -> None:
    server, out = _make_server(tmp_path)
    project = _workflow(tmp_path, "wf")
    server.sessions.use_project(str(project))
    session = _attach_session(server, "android:stub", project)
    stopped = _call(server, out, "jev.run.stop", {"deviceId": "android:stub", "workflowRoot": str(project)})
    assert "error" not in stopped, stopped
    assert session.jev.stopped == [{"root": str(project), "runId": None}]

    missing = _call(server, out, "jev.run.status", {})
    assert "error" in missing
    assert "缺少参数 deviceId" in missing["error"]["message"]


def test_save_rejects_jev_document_in_a_flow_workflow(tmp_path: Path) -> None:
    """类型绑在文件上：流程工作流不能写 jev.json（老版本编辑器对所有工作流开放留下的坑）。"""
    server, out = _make_server(tmp_path)
    flow = _workflow(tmp_path, "流程")
    workflow_files.write_manifest(
        str(flow), {"version": 2, "type": "flow", "defaults": {}, "recognizers": {}, "variables": {}}
    )
    server.sessions.use_project(str(flow))

    response = _call(server, out, "jev.save", {"automation": _valid_automation()})

    assert "error" in response, response
    assert "流程" in response["error"]["message"]
    assert "不能保存 Jev 配置" in response["error"]["message"]
    assert not (flow / "jev.json").exists(), "拒绝保存就一个字节都不写"
