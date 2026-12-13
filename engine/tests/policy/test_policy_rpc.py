"""`policy.*` RPC 的端到端测试：真实 RpcServer 注册 + 工作流目录里的 policy.json。

这里验的是**接入现有 RPC 注册**后的行为（`rpc/session.py` 聚合里挂了 `policy.register`），
不是单独调用 `policy.register` —— 少挂一行时这组测试会直接报 not found。
"""

from __future__ import annotations

import io
import json
import os
from pathlib import Path
from typing import Any, cast

from gamepilot import workflow_files
from gamepilot.project import Project
from gamepilot.rpc.stdio import RpcServer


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


def _valid_policy() -> dict[str, Any]:
    return {
        "version": 1,
        "name": "战斗策略",
        "root": {
            "id": "root",
            "type": "selector",
            "children": [
                {"id": "dodge", "type": "skill", "params": {"skill": "dodge"}},
                {
                    "id": "attack",
                    "type": "cooldown",
                    "params": {"cooldownMs": 250},
                    "children": [
                        {
                            "id": "combo",
                            "type": "sequence",
                            "children": [{"id": "hit", "type": "skill", "params": {"skill": "attack"}}],
                        }
                    ],
                },
            ],
        },
    }


def _workflow(tmp_path: Path, name: str) -> Path:
    directory = tmp_path / name
    directory.mkdir()
    return directory


def _workflow_with_manifest(tmp_path: Path, name: str, type_: str) -> Path:
    """带清单的工作流目录（显式 workflowRoot 只认真正的工作流）。"""
    directory = _workflow(tmp_path, name)
    workflow_files.write_manifest(
        str(directory),
        {"version": 2, "type": type_, "defaults": {}, "recognizers": {}, "variables": {}},
    )
    return directory


def test_get_save_can_target_an_explicit_workflow_root(tmp_path: Path) -> None:
    """切目录后迟到的保存要能写明目标 root，不能写到新的当前工作流里。"""
    server, out = _make_server(tmp_path)
    current = _workflow_with_manifest(tmp_path, "current", "flow")
    other = _workflow_with_manifest(tmp_path, "other", "policy")
    server.sessions.use_project(str(current))

    saved = _call(server, out, "policy.save", {"policy": _valid_policy(), "workflowRoot": str(other)})
    assert "error" not in saved, saved
    assert saved["result"]["path"] == str(other / "policy.json")
    assert (other / "policy.json").is_file()
    assert not (current / "policy.json").exists(), "不能写到当前工作流"

    fetched = _call(server, out, "policy.get", {"workflowRoot": str(other)})
    assert fetched["result"]["exists"] is True
    assert fetched["result"]["path"] == str(other / "policy.json")

    missing = _workflow(tmp_path, "missing")
    failed = _call(server, out, "policy.save", {"policy": _valid_policy(), "workflowRoot": str(missing)})
    assert "工作流目录不存在" in failed["error"]["message"]


def test_policy_methods_are_registered(tmp_path: Path) -> None:
    server, _out = _make_server(tmp_path)
    for method in ("policy.get", "policy.save", "policy.validate"):
        assert method in server._handlers, method


def test_get_without_project_returns_empty_state(tmp_path: Path) -> None:
    server, out = _make_server(tmp_path)
    assert not server.sessions.project.root
    response = _call(server, out, "policy.get", {})
    assert "error" not in response, response
    assert response["result"] == {"exists": False, "path": "", "policy": None}

    failed = _call(server, out, "policy.save", {"policy": _valid_policy()})
    assert "error" in failed
    assert "还没有选择脚本" in failed["error"]["message"]


def test_save_then_get_round_trip(tmp_path: Path) -> None:
    server, out = _make_server(tmp_path)
    project = _workflow(tmp_path, "wf")
    server.sessions.use_project(str(project))

    saved = _call(server, out, "policy.save", {"policy": _valid_policy()})
    assert "error" not in saved, saved
    result = saved["result"]
    assert result["ok"] is True
    assert result["path"] == str(project / "policy.json")
    assert result["policy"]["root"]["children"][1]["params"] == {"cooldown_ms": 250}
    on_disk = json.loads((project / "policy.json").read_text(encoding="utf-8"))
    assert on_disk == result["policy"]

    fetched = _call(server, out, "policy.get", {})
    assert "error" not in fetched, fetched
    assert fetched["result"]["exists"] is True
    assert fetched["result"]["path"] == str(project / "policy.json")
    assert fetched["result"]["policy"] == result["policy"]


def test_runtime_shaped_node_tree_is_wrapped_on_save(tmp_path: Path) -> None:
    """运行时直接给的节点树（顶层 type）也能存：落盘是带 version/root 的文档。"""
    server, out = _make_server(tmp_path)
    project = _workflow(tmp_path, "wf")
    server.sessions.use_project(str(project))
    payload = {
        "type": "sequence",
        "id": "root",
        "claim": ["input.pointer"],
        "children": [{"type": "skill", "id": "tap", "params": {"action": {"type": "tap", "x": 0.5, "y": 0.5}}}],
    }
    saved = _call(server, out, "policy.save", {"policy": payload})
    assert "error" not in saved, saved
    document = saved["result"]["policy"]
    assert document["version"] == 1
    assert document["root"]["id"] == "root"
    assert document["root"]["claim"] == ["input.pointer"]
    assert json.loads((project / "policy.json").read_text(encoding="utf-8")) == document


def test_validate_is_pure_and_reports_errors(tmp_path: Path) -> None:
    server, out = _make_server(tmp_path)
    project = _workflow(tmp_path, "wf")
    server.sessions.use_project(str(project))

    valid = _call(server, out, "policy.validate", {"policy": _valid_policy()})
    assert valid["result"] == {"ok": True, "errors": []}
    assert not (project / "policy.json").exists()

    broken = _valid_policy()
    broken["version"] = 9
    broken["root"]["children"][0]["type"] = "unknown-node"
    invalid = _call(server, out, "policy.validate", {"policy": broken})
    assert "error" not in invalid, invalid
    assert invalid["result"]["ok"] is False
    assert len(invalid["result"]["errors"]) >= 2
    assert not (project / "policy.json").exists()


def test_save_rejects_invalid_policy_and_keeps_previous_file(tmp_path: Path) -> None:
    server, out = _make_server(tmp_path)
    project = _workflow(tmp_path, "wf")
    server.sessions.use_project(str(project))
    first = _call(server, out, "policy.save", {"policy": _valid_policy()})
    assert "error" not in first
    before = (project / "policy.json").read_bytes()

    failed = _call(server, out, "policy.save", {"policy": {"version": 1, "root": []}})
    assert "error" in failed
    assert "校验失败" in failed["error"]["message"]
    assert (project / "policy.json").read_bytes() == before


def test_get_surfaces_broken_file_instead_of_empty_policy(tmp_path: Path) -> None:
    server, out = _make_server(tmp_path)
    project = _workflow(tmp_path, "wf")
    server.sessions.use_project(str(project))
    (project / "policy.json").write_text("{broken", encoding="utf-8")

    response = _call(server, out, "policy.get", {})
    assert "error" in response
    assert "不是合法 JSON" in response["error"]["message"]


def test_device_scope_uses_connected_workflow(tmp_path: Path) -> None:
    server, out = _make_server(tmp_path)
    current = _workflow(tmp_path, "current")
    other = _workflow(tmp_path, "other")
    server.sessions.use_project(str(current))

    class _StubSession:
        def __init__(self, root: Path) -> None:
            self.project = Project(root=str(root))

    sessions = cast("dict[str, Any]", server.sessions.sessions)
    sessions["android:stub"] = _StubSession(other)

    saved = _call(server, out, "policy.save", {"deviceId": "android:stub", "policy": _valid_policy()})
    assert "error" not in saved, saved
    assert saved["result"]["path"] == str(other / "policy.json")
    assert not (current / "policy.json").exists()

    scoped = _call(server, out, "policy.get", {"deviceId": "android:stub"})
    assert scoped["result"]["exists"] is True
    assert scoped["result"]["policy"] is not None

    current_scope = _call(server, out, "policy.get", {})
    assert current_scope["result"]["exists"] is False
    assert current_scope["result"]["policy"] is None

    fallback = _call(server, out, "policy.get", {"deviceId": "offline-device"})
    assert fallback["result"]["exists"] is False


def test_save_does_not_touch_graph_json(tmp_path: Path) -> None:
    server, out = _make_server(tmp_path)
    project = _workflow(tmp_path, "wf")
    server.sessions.use_project(str(project))
    graph = project / "graph.json"
    graph.write_text('{"flow": {"steps": []}}', encoding="utf-8")
    before = graph.read_bytes()

    saved = _call(server, out, "policy.save", {"policy": _valid_policy()})
    assert "error" not in saved, saved
    assert graph.read_bytes() == before


def test_save_requires_policy_object(tmp_path: Path) -> None:
    server, out = _make_server(tmp_path)
    project = _workflow(tmp_path, "wf")
    server.sessions.use_project(str(project))
    response = _call(server, out, "policy.save", {"policy": "not-an-object"})
    assert "error" in response
    assert "缺少 policy 参数" in response["error"]["message"]
    assert not (project / "policy.json").exists()


def test_save_rejects_policy_document_in_a_flow_workflow(tmp_path: Path) -> None:
    """类型绑在文件上：流程工作流不能写 policy.json（从写入入口断掉混类型目录）。"""
    server, out = _make_server(tmp_path)
    flow = _workflow_with_manifest(tmp_path, "流程", "flow")
    server.sessions.use_project(str(flow))

    response = _call(server, out, "policy.save", {"policy": _valid_policy()})

    assert "error" in response, response
    assert "流程" in response["error"]["message"]
    assert "不能保存行为树配置" in response["error"]["message"]
    assert not (flow / "policy.json").exists(), "拒绝保存就一个字节都不写"
