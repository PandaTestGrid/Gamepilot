"""工作流目录层（= 一个目录 = 一个工作流）与 `workflow.*` RPC 的测试。

磁盘布局见 `gamepilot.workflow_files`：`workflow.json` 清单（所有类型都有，也是工作流身份）
+ 按类型的内容文件（流程 `graph.json` / 行为树 `policy.json` / Jev `jev.json`）+ `templates/`。

全部在 `tmp_path` 上跑，**不碰仓库里的 `workspaces/`**：

- library 层：名称校验、列举（跳过无清单的目录、排序、计数字段、modified）、
  create / duplicate / rename / delete（真删除）的落盘行为；
- RPC 层：`RpcServer` + `io.StringIO`（不拉起子进程）跑通
  `workflow.create → workflow.duplicate → workflow.rename → workflow.delete`，
  断言契约里的返回形状（`{created/root/removed, current, items}`）与"当前工作流"的切换。
"""

from __future__ import annotations

import io
import json
import os
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest

from gamepilot import config, library, workspace
from gamepilot.core.graph import Graph
from gamepilot.jev import store as jev_store
from gamepilot.policy import store as policy_store
from gamepilot.rpc.stdio import RpcServer

# --------------------------------------------------------------------------- #
# 工具
# --------------------------------------------------------------------------- #


def _write_workflow(
    base: Path,
    name: str,
    *,
    nodes: int = 0,
    edges: int = 0,
    recognizers: int = 0,
    templates: int = 0,
) -> Path:
    """造一个**合法**的新布局工作流目录（workflow.json 清单 + graph.json + templates/），用于列举计数断言。"""
    root = base / name
    (root / "templates").mkdir(parents=True)
    labels = [f"r{index}" for index in range(recognizers)]
    specs = {
        label: {"type": "color", "target_bgr": [10, 20, 30], "tolerance": 30, "min_pixels": 10} for label in labels
    }
    node_list = [
        {"id": f"n{index}", "name": f"界面{index}", "enter": [labels[index % len(labels)]] if labels else []}
        for index in range(nodes)
    ]
    edge_list = [
        {
            "id": f"e{index}",
            "when": labels[index % len(labels)],
            "action": {"type": "click", "target": labels[index % len(labels)]},
        }
        for index in range(edges)
    ]
    graph = Graph.from_dict({"nodes": node_list, "edges": edge_list, "recognizers": specs}, base_dir=str(root))
    graph.save(str(root / library.GRAPH_FILE))
    for index in range(templates):
        (root / "templates" / f"t{index}.png").write_bytes(b"png")
    return root


def _write_legacy_workflow(base: Path, name: str, payload: dict[str, Any]) -> Path:
    """造一个老布局工作流：只有 graph.json，清单字段（识别器 / 默认值 / 类型）混在里面。"""
    root = base / name
    (root / "templates").mkdir(parents=True)
    (root / library.GRAPH_FILE).write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
    return root


def _call(server: RpcServer, out: io.StringIO, method: str, params: dict[str, Any] | None = None) -> dict[str, Any]:
    """走一次真实 JSON-RPC 往返（handle_line），返回 result。"""
    out.seek(0)
    out.truncate(0)
    server.handle_line(json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": params or {}}))
    frames = [json.loads(line) for line in out.getvalue().splitlines() if line.strip()]
    assert frames, f"{method} 没有任何响应"
    response = frames[-1]
    assert "error" not in response, response
    result = response["result"]
    assert isinstance(result, dict), f"result 必须是对象: {result!r}"
    return result


def _call_error(
    server: RpcServer, out: io.StringIO, method: str, params: dict[str, Any] | None = None
) -> dict[str, Any]:
    out.seek(0)
    out.truncate(0)
    server.handle_line(json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": params or {}}))
    response = json.loads(out.getvalue().splitlines()[-1])
    assert "error" in response, response
    error = response["error"]
    assert isinstance(error, dict)
    return error


# --------------------------------------------------------------------------- #
# 名称校验
# --------------------------------------------------------------------------- #


@pytest.mark.parametrize("name", ["主页", "home", "home-1", "a b", "x_y.z", "A" * library.MAX_NAME_LEN])
def test_validate_name_accepts_legal_names(name: str) -> None:
    assert library.validate_name(name) == name


@pytest.mark.parametrize(
    "name",
    [
        "",
        "a/b",
        "a\\b",
        "a:b",
        "a*b",
        "a?b",
        'a"b',
        "a<b",
        "a>b",
        "a|b",
        ".hidden",
        "trailing.",
        ".",
        "A" * (library.MAX_NAME_LEN + 1),
    ],
)
def test_validate_name_rejects_with_chinese_message(name: str) -> None:
    with pytest.raises(ValueError) as excinfo:
        library.validate_name(name)
    message = str(excinfo.value)
    assert message, "错误信息不能为空"
    assert any("\u4e00" <= char <= "\u9fff" for char in message), f"错误信息要是中文、能直接给用户看: {message}"


def test_validate_name_subject_is_customisable() -> None:
    """规则是同一套，但错误文案要说是"谁"的名字（工作流名 / 别的场景）。"""
    with pytest.raises(ValueError, match="项目名不能包含这些字符"):
        library.validate_name("a/b", "项目名")
    with pytest.raises(ValueError, match="工作流名不能包含这些字符"):
        library.validate_name("a/b")


# --------------------------------------------------------------------------- #
# 列举
# --------------------------------------------------------------------------- #


def test_list_workflows_skips_trash_and_dirs_without_graph(tmp_path: Path) -> None:
    _write_workflow(tmp_path, "beta", nodes=2, edges=1, recognizers=1, templates=3)
    _write_workflow(tmp_path, "alpha")
    (tmp_path / "no-graph").mkdir()  # 没有 graph.json：不是工作流
    (tmp_path / ".trash" / "old-20240101-000000").mkdir(parents=True)  # 老版本留下的回收站：隐藏目录，不算工作流
    (tmp_path / "graph.json").write_text("{}", encoding="utf-8")  # 工作区根自己的文件更不算
    (tmp_path / "beta" / "templates" / "sub").mkdir()  # templates 只数文件，不数目录

    items = library.list_workflows(str(tmp_path))

    assert [item["name"] for item in items] == ["alpha", "beta"], "按 name 排序"
    assert set(items[0]) == {
        "name",
        "root",
        "nodes",
        "edges",
        "recognizers",
        "templates",
        "modified",
        "trigger",
        "type",
    }
    assert (items[0]["nodes"], items[0]["edges"], items[0]["recognizers"], items[0]["templates"]) == (0, 0, 0, 0)
    assert (items[1]["nodes"], items[1]["edges"], items[1]["recognizers"], items[1]["templates"]) == (2, 1, 1, 3)
    assert items[1]["root"] == str(tmp_path / "beta")


def test_list_workflows_reports_first_trigger_condition(tmp_path: Path) -> None:
    root = _write_workflow(tmp_path, "beta")
    graph = Graph.load(str(root / library.GRAPH_FILE))
    graph.flow = {"steps": [{"id": "trigger", "type": "schedule", "params": {"at": "09:00"}}]}
    graph.save(str(root / library.GRAPH_FILE))

    item = next(entry for entry in library.list_workflows(str(tmp_path)) if entry["name"] == "beta")

    assert item["trigger"] == {"type": "schedule", "params": {"at": "09:00"}}


def test_list_workflows_on_missing_base_is_empty(tmp_path: Path) -> None:
    assert library.list_workflows(str(tmp_path / "nope")) == []


def test_workflow_modified_is_int_and_counts_graph(tmp_path: Path) -> None:
    """`modified` = max(graph.json mtime, 工作流目录 mtime)，是整数。"""
    root = _write_workflow(tmp_path, "alpha")
    assert isinstance(library.workflow_modified(str(root)), int)
    assert library.workflow_modified(str(root)) > 0


# --------------------------------------------------------------------------- #
# 新建 / 复制 / 改名 / 删除
# --------------------------------------------------------------------------- #


def test_create_workflow_makes_empty_graph_and_templates(tmp_path: Path) -> None:
    root = library.create_workflow(str(tmp_path), "新工作流")

    assert root == str(tmp_path / "新工作流")
    assert (tmp_path / "新工作流" / "templates").is_dir()
    graph = Graph.load(str(tmp_path / "新工作流" / library.GRAPH_FILE))
    assert graph.nodes == {} and graph.edges == [] and graph.specs == {}
    assert graph.flow is not None
    assert graph.flow["steps"][0]["type"] == "schedule"
    assert graph.flow["steps"][0]["params"]["at"] == "09:00"

    listing = library.list_workflows(str(tmp_path))
    assert [item["name"] for item in listing] == ["新工作流"]
    assert listing[0]["templates"] == 0


def test_create_workflow_rejects_bad_name_duplicate_and_missing_base(tmp_path: Path) -> None:
    library.create_workflow(str(tmp_path), "alpha")

    with pytest.raises(ValueError, match="已经有叫"):
        library.create_workflow(str(tmp_path), "alpha")
    with pytest.raises(ValueError, match="不能包含"):
        library.create_workflow(str(tmp_path), "a/b")
    with pytest.raises(ValueError, match="不存在"):
        library.create_workflow(str(tmp_path / "nope"), "alpha")


# --------------------------------------------------------------------------- #
# 工作流类型（policy / jev / flow）
# --------------------------------------------------------------------------- #


def test_create_workflow_defaults_to_flow_type(tmp_path: Path) -> None:
    root = Path(library.create_workflow(str(tmp_path), "默认"))

    manifest = json.loads((root / library.MANIFEST_FILE).read_text(encoding="utf-8"))
    content = json.loads((root / library.GRAPH_FILE).read_text(encoding="utf-8"))
    assert library.DEFAULT_WORKFLOW_TYPE == "flow"
    assert manifest["version"] == 2
    assert manifest["type"] == "flow"
    assert "workflow_type" not in manifest["defaults"], "类型只写在清单的 type 里"
    # graph.json 只放流程内容：清单字段（识别器 / 默认值 / 变量）不进内容文件
    assert "recognizers" not in content and "defaults" not in content
    assert content["flow"]["steps"][0]["type"] == "schedule", "默认触发步骤不能被类型覆盖"
    assert content["flow"]["steps"][0]["params"]["at"] == "09:00"
    assert library.list_workflows(str(tmp_path))[0]["type"] == "flow"


@pytest.mark.parametrize("workflow_type", ["policy", "jev"])
def test_create_workflow_persists_explicit_type(tmp_path: Path, workflow_type: str) -> None:
    root = Path(library.create_workflow(str(tmp_path), workflow_type, workflow_type))

    manifest = json.loads((root / library.MANIFEST_FILE).read_text(encoding="utf-8"))
    assert manifest["type"] == workflow_type
    assert not (root / library.GRAPH_FILE).exists(), "行为树 / Jev 工作流目录里没有 graph.json"
    # 类型占位文件：目录里一眼能看出是行为树还是 Jev（不用打开清单猜）
    content_file = root / (library.POLICY_FILE if workflow_type == "policy" else library.JEV_FILE)
    assert json.loads(content_file.read_text(encoding="utf-8")) == {}
    expected = {"templates", "workflow.json", content_file.name}
    assert {entry.name for entry in root.iterdir()} == expected
    # 占位文件 = "还没内容"，读取按空处理（界面显示模板/空积木图，不当坏文件报错）
    if workflow_type == "policy":
        assert policy_store.load_policy(str(root)) is None
    else:
        assert jev_store.load_jev(str(root)) is None
    graph = Graph.load_workflow(str(root))
    assert graph.workflow_type == workflow_type
    assert graph.flow is None
    assert library.list_workflows(str(tmp_path))[0]["type"] == workflow_type
    assert library.list_workflows(str(tmp_path))[0]["trigger"] is None


def test_create_workflow_rejects_unknown_type(tmp_path: Path) -> None:
    with pytest.raises(ValueError) as excinfo:
        library.create_workflow(str(tmp_path), "坏的", "unknown")

    message = str(excinfo.value)
    assert "未知的工作流类型：unknown" in message
    assert "policy / jev / flow" in message
    assert any("\u4e00" <= char <= "\u9fff" for char in message), "错误信息要是中文、能直接给用户看"
    assert not (tmp_path / "坏的").exists(), "非法类型在建目录之前就报错"


def _legacy_payload(**overrides: Any) -> dict[str, Any]:
    """老布局 graph.json 的最小合法骨架（清单 + 内容混在一起）。"""
    payload: dict[str, Any] = {
        "version": 1,
        "defaults": {"vote": 2, "tick_ms": 200},
        "recognizers": {},
        "nodes": [],
        "edges": [],
    }
    payload.update(overrides)
    return payload


def test_list_workflows_infers_type_from_legacy_files(tmp_path: Path) -> None:
    """老布局（只有 graph.json、没有清单 type）按同目录的 policy.json / jev.json 推断类型。"""
    policy_root = _write_legacy_workflow(tmp_path, "老行为树", _legacy_payload())
    (policy_root / "policy.json").write_text("{}", encoding="utf-8")
    jev_root = _write_legacy_workflow(tmp_path, "老自动", _legacy_payload())
    (jev_root / "jev.json").write_text("{}", encoding="utf-8")
    _write_legacy_workflow(tmp_path, "老流程", _legacy_payload())
    both_root = _write_legacy_workflow(tmp_path, "两个都有", _legacy_payload())
    (both_root / "policy.json").write_text("{}", encoding="utf-8")
    (both_root / "jev.json").write_text("{}", encoding="utf-8")

    types = {item["name"]: item["type"] for item in library.list_workflows(str(tmp_path))}

    assert types == {
        "老行为树": "policy",
        "老自动": "jev",
        "老流程": "flow",
        "两个都有": "policy",  # policy 优先于 jev
    }
    # 列举会顺带把老布局迁移成 workflow.json（内容文件按需保留）
    for name in types:
        assert (tmp_path / name / library.MANIFEST_FILE).is_file(), f"{name} 应被迁移"


def test_list_workflows_ignores_unknown_type_in_defaults(tmp_path: Path) -> None:
    """`defaults` 里写着不认识的值（手改/旧版本）→ 按文件推断，不把脏值回给前端。"""
    root = _write_legacy_workflow(tmp_path, "脏类型", _legacy_payload(defaults={"workflow_type": "unknown"}))
    (root / "jev.json").write_text("{}", encoding="utf-8")

    assert library.list_workflows(str(tmp_path))[0]["type"] == "jev"

    manifest = json.loads((root / library.MANIFEST_FILE).read_text(encoding="utf-8"))
    assert manifest["type"] == "jev"
    assert "workflow_type" not in manifest["defaults"], "迁移时类型挪到清单的 type"


def test_list_workflows_broken_graph_infers_type_from_files(tmp_path: Path) -> None:
    """坏 graph.json 的兜底项也要有 type —— 读不回图，只能按目录里的文件推断。"""
    root = tmp_path / "坏图"
    (root / "templates").mkdir(parents=True)
    (root / library.GRAPH_FILE).write_text("{ 坏掉的 json", encoding="utf-8")
    (root / "policy.json").write_text("{}", encoding="utf-8")

    item = library.list_workflows(str(tmp_path))[0]

    assert "error" in item
    assert item["type"] == "policy"


def test_duplicate_workflow_copies_graph_and_whole_templates_dir(tmp_path: Path) -> None:
    source = _write_workflow(tmp_path, "alpha", nodes=2, edges=1, recognizers=1, templates=1)
    (source / "templates" / "logo.png").write_bytes(b"png-bytes")

    copy = library.duplicate_workflow(str(source), str(tmp_path), "alpha-copy")

    assert copy == str(tmp_path / "alpha-copy")
    assert (tmp_path / "alpha-copy" / library.MANIFEST_FILE).read_text(encoding="utf-8") == (
        source / library.MANIFEST_FILE
    ).read_text(encoding="utf-8")
    assert (tmp_path / "alpha-copy" / library.GRAPH_FILE).read_text(encoding="utf-8") == (
        source / library.GRAPH_FILE
    ).read_text(encoding="utf-8")
    assert sorted(item.name for item in (tmp_path / "alpha-copy" / "templates").iterdir()) == [
        "logo.png",
        "t0.png",
    ]
    assert (tmp_path / "alpha-copy" / "templates" / "logo.png").read_bytes() == b"png-bytes"

    counted = {item["name"]: item for item in library.list_workflows(str(tmp_path))}
    assert (counted["alpha-copy"]["nodes"], counted["alpha-copy"]["templates"]) == (2, 2)
    assert counted["alpha-copy"]["type"] == "flow"

    # 副本是独立的一份：改副本不影响原工作流
    (tmp_path / "alpha-copy" / library.GRAPH_FILE).write_text("{}", encoding="utf-8")
    assert set(Graph.load(str(source / library.GRAPH_FILE)).nodes) == {"n0", "n1"}


def test_duplicate_workflow_copies_manifest_type_and_content(tmp_path: Path) -> None:
    """flow / policy 各复制一份：清单（含 type、识别器）与按类型的内容文件都跟着走。"""
    flow = _write_workflow(tmp_path, "流程", nodes=1, recognizers=1, templates=1)
    flow_copy = Path(library.duplicate_workflow(str(flow), str(tmp_path), "流程-副本"))
    assert json.loads((flow_copy / library.MANIFEST_FILE).read_text(encoding="utf-8"))["type"] == "flow"
    assert (flow_copy / library.GRAPH_FILE).is_file()
    assert set(Graph.load_workflow(str(flow_copy)).nodes) == {"n0"}
    assert "r0" in Graph.load_workflow(str(flow_copy)).specs

    # 行为树：清单 + policy.json，复制后依然没有 graph.json
    policy = Path(library.create_workflow(str(tmp_path), "行为树", "policy"))
    graph = Graph.load_workflow(str(policy))
    graph.add_recognizer("logo", {"type": "color", "target_bgr": [10, 20, 30], "tolerance": 30, "min_pixels": 10})
    graph.save()
    (policy / "policy.json").write_text('{"version": 1, "root": "n_1"}', encoding="utf-8")

    policy_copy = Path(library.duplicate_workflow(str(policy), str(tmp_path), "行为树-副本"))

    manifest = json.loads((policy_copy / library.MANIFEST_FILE).read_text(encoding="utf-8"))
    assert manifest["type"] == "policy"
    assert "logo" in manifest["recognizers"], "识别器跟着复制"
    assert (policy_copy / "policy.json").read_text(encoding="utf-8") == (policy / "policy.json").read_text(
        encoding="utf-8"
    )
    assert not (policy_copy / library.GRAPH_FILE).exists(), "复制不会给行为树塞一个 graph.json"


def test_duplicate_workflow_rejects_bad_source_duplicate_name_and_bad_name(tmp_path: Path) -> None:
    source = _write_workflow(tmp_path, "alpha")
    library.duplicate_workflow(str(source), str(tmp_path), "beta")

    with pytest.raises(ValueError, match="已经有叫「beta」的工作流了"):
        library.duplicate_workflow(str(source), str(tmp_path), "beta")
    with pytest.raises(ValueError, match="工作流目录不存在"):
        library.duplicate_workflow(str(tmp_path / "nope"), str(tmp_path), "gamma")
    with pytest.raises(ValueError, match="不能以"):
        library.duplicate_workflow(str(source), str(tmp_path), ".hidden")


def test_rename_workflow_moves_the_directory(tmp_path: Path) -> None:
    source = _write_workflow(tmp_path, "alpha", nodes=1, recognizers=1)

    renamed = library.rename_workflow(str(source), "beta")

    assert renamed == str(tmp_path / "beta")
    assert not source.exists(), "旧目录必须消失"
    assert set(Graph.load(str(tmp_path / "beta" / library.GRAPH_FILE)).nodes) == {"n0"}
    assert [item["name"] for item in library.list_workflows(str(tmp_path))] == ["beta"]


def test_rename_workflow_rejects_existing_target_and_missing_source(tmp_path: Path) -> None:
    library.create_workflow(str(tmp_path), "alpha")
    library.create_workflow(str(tmp_path), "beta")

    with pytest.raises(ValueError, match="已经有叫"):
        library.rename_workflow(str(tmp_path / "alpha"), "beta")
    with pytest.raises(ValueError, match="不能包含"):
        library.rename_workflow(str(tmp_path / "alpha"), "a:b")
    with pytest.raises(ValueError, match="不存在"):
        library.rename_workflow(str(tmp_path / "nope"), "gamma")

    # 改成同名：幂等，而不是报"已存在"（界面的改名框原样提交时会走到这里）
    assert library.rename_workflow(str(tmp_path / "alpha"), "alpha") == str(tmp_path / "alpha")


def test_remove_dir_deletes_for_real(tmp_path: Path) -> None:
    """删除是真删除：目录连内容一起没了，也不留回收站。"""
    source = _write_workflow(tmp_path, "alpha", nodes=1, recognizers=1, templates=1)

    removed = Path(library.remove_dir(str(source), "工作流目录"))

    assert not source.exists(), "目录真的删掉了"
    assert removed.resolve() == source.resolve()
    assert not (tmp_path / ".trash").exists(), "不再有回收站"
    assert library.list_workflows(str(tmp_path)) == []


def test_remove_dir_survives_locked_evidence_file(tmp_path: Path) -> None:
    """运行中的证据文件被占用（Windows 上 rmtree 会 WinError 32）时，不能留半截工作流。

    先删清单（workflow.json = 身份）→ 这个目录立刻不再算工作流（列表/切换都看不到）；
    被占用的 trace.jsonl 删不掉就留着，等占用解除（这里就是测试里关掉文件）后能清干净。
    """
    if os.name != "nt":
        pytest.skip("只有 Windows 会锁住被打开的文件（POSIX 允许删除）")
    source = _write_workflow(tmp_path, "探索", nodes=1, recognizers=1, templates=1)
    run_dir = source / ".runs" / "20260101-000000"
    run_dir.mkdir(parents=True)
    trace = run_dir / "trace.jsonl"
    trace.write_text("{}", encoding="utf-8")

    handle = trace.open("a", encoding="utf-8")
    try:
        removed = library.remove_dir(str(source), "工作流目录")

        assert Path(removed) == source
        assert not (source / library.MANIFEST_FILE).exists(), "清单（身份）先删掉"
        assert not (source / library.GRAPH_FILE).exists(), "内容文件也先删掉"
        assert library.list_workflows(str(tmp_path)) == [], "不再算工作流，列表里不能出现半截工作流"
    finally:
        handle.close()

    # 占用解除后再删一次：残留能清干净，不会永远留一个同名目录挡住"再建同名工作流"
    if source.exists():
        library.remove_dir(str(source), "工作流目录")
    assert not source.exists(), "占用解除后残留应被清掉"


def test_remove_dir_rejects_missing_dir(tmp_path: Path) -> None:
    with pytest.raises(ValueError, match="不存在"):
        library.remove_dir(str(tmp_path / "nope"), "工作流目录")


# --------------------------------------------------------------------------- #
# RPC 层：workflow.* 全流程（契约 v4 §2.2 / §2.3）
# --------------------------------------------------------------------------- #


@pytest.fixture()
def rpc(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[tuple[RpcServer, io.StringIO, Path]]:
    """真实 RpcServer + StringIO（不拉子进程）；工作区、配置目录、当前工作流都在 tmp_path 下。"""
    ws = tmp_path / "workspace"
    monkeypatch.setenv(workspace.WORKSPACE_DIR_ENV, str(ws))
    monkeypatch.setenv(config.CONFIG_DIR_ENV, str(tmp_path / "config"))
    monkeypatch.setenv("GAMEPILOT_PROJECT_DIR", str(tmp_path / "当前工作流"))
    ws.mkdir()
    out = io.StringIO()
    server = RpcServer(io.StringIO(), out)
    yield server, out, ws


def test_workflow_lifecycle_over_rpc(rpc: tuple[RpcServer, io.StringIO, Path]) -> None:
    server, out, ws = rpc
    manager = server.sessions
    before = _call(server, out, "project.get")["root"]

    # workflow.create：名字必填、建在工作区根下、建完切过去
    missing = _call_error(server, out, "workflow.create", {})
    assert "缺少参数 name" in missing["message"]
    created = _call(server, out, "workflow.create", {"name": "斗技"})
    assert created["created"] == str(ws / "斗技"), "工作流是工作区根的直接子目录"
    assert created["current"] == created["created"], "建完切过去"
    assert before != created["current"] and manager.project_info()["root"] == created["created"]
    assert (ws / "斗技" / library.MANIFEST_FILE).is_file(), "清单（身份）总是写"
    assert (ws / "斗技" / library.GRAPH_FILE).is_file(), "流程是 flow 类型：内容落 graph.json"
    assert (ws / "斗技" / "templates").is_dir()
    assert created["items"][0]["type"] == "flow", "不传 type 时默认 flow（流程）"
    assert created["items"][0]["autoTrigger"] == "schedule"
    assert set(created["items"][0]) == {
        "autoTrigger",
        "name",
        "root",
        "nodes",
        "edges",
        "recognizers",
        "templates",
        "modified",
        "trigger",
        "type",
    }

    # project.set 切到别处后，workflow.create 仍然建在当前**工作区**根下
    _call(server, out, "project.set", {"dir": str(ws / "斗技")})
    second = _call(server, out, "workflow.create", {"name": "御魂"})
    assert second["created"] == str(ws / "御魂")
    assert [item["name"] for item in second["items"]] == ["御魂", "斗技"], "按 name 排序"

    # workflow.duplicate：连 templates/ 一起复制，并切到副本
    (ws / "斗技" / "templates" / "logo.png").write_bytes(b"png")
    copied = _call(server, out, "workflow.duplicate", {"dir": str(ws / "斗技")})
    assert copied["created"] == str(ws / "斗技-副本")
    assert copied["current"] == copied["created"], "复制完切到副本"
    assert (ws / "斗技-副本" / "templates" / "logo.png").read_bytes() == b"png"
    assert next(item for item in copied["items"] if item["name"] == "斗技-副本")["templates"] == 1

    # workflow.rename 非当前工作流：当前不动
    renamed = _call(server, out, "workflow.rename", {"dir": str(ws / "斗技"), "name": "斗技改"})
    assert renamed["current"] == copied["current"]
    assert (ws / "斗技改").is_dir() and not (ws / "斗技").exists()
    assert [item["name"] for item in renamed["items"]] == ["御魂", "斗技-副本", "斗技改"], "按 name 排序"

    # workflow.rename 当前工作流：跟着改
    renamed = _call(server, out, "workflow.rename", {"dir": copied["current"], "name": "百鬼"})
    assert renamed["current"] == str(ws / "百鬼")
    assert manager.project_info()["root"] == renamed["current"]

    # workflow.delete 当前工作流：**真删除**，并切到剩下的第一个
    deleted = _call(server, out, "workflow.delete", {"dir": renamed["current"]})
    assert deleted["current"] == str(ws / "御魂"), "切到剩下的第一个（按 name 排序）"
    assert [item["name"] for item in deleted["items"]] == ["御魂", "斗技改"]
    assert not (ws / "百鬼").exists(), "目录真的删掉了"
    assert not (ws / ".trash").exists(), "不再有回收站"
    assert Path(str(deleted["removed"])).name == "百鬼"

    # 全删掉：当前工作流变空串（不自动补建任何东西）
    for item in _call(server, out, "workspace.tree")["workflows"]:
        last = _call(server, out, "workflow.delete", {"dir": item["root"]})
    assert last["items"] == [] and last["current"] == ""
    assert _call(server, out, "workspace.tree") == {"root": str(ws), "workflows": []}
    assert _call(server, out, "project.get")["root"] == ""


def test_workflow_errors_are_user_facing(rpc: tuple[RpcServer, io.StringIO, Path]) -> None:
    server, out, ws = rpc
    _call(server, out, "workflow.create", {"name": "斗技"})

    bad_name = _call_error(server, out, "workflow.create", {"name": "坏/名字"})
    assert bad_name["code"] == -32603
    assert "工作流名不能包含" in bad_name["message"]

    duplicate = _call_error(server, out, "workflow.create", {"name": "斗技"})
    assert "已经有叫「斗技」的工作流了" in duplicate["message"]

    missing = _call_error(server, out, "workflow.delete", {"dir": str(ws / "没有这个工作流")})
    assert "工作流目录不存在" in missing["message"]

    # 层错了要报错，不猜、不级联：workflow.delete 不删工作区本身
    wrong_layer = _call_error(server, out, "workflow.delete", {"dir": str(ws)})
    assert "工作流目录不存在" in wrong_layer["message"]
    assert ws.is_dir()

    no_dir = _call_error(server, out, "workflow.delete")
    assert "缺少参数 dir" in no_dir["message"]

    missing_dir = _call_error(server, out, "workflow.rename", {"dir": str(ws / "没有"), "name": "x"})
    assert "工作流目录不存在" in missing_dir["message"]

    bad_type = _call_error(server, out, "workflow.create", {"name": "坏类型", "type": "unknown"})
    assert "未知的工作流类型：unknown" in bad_type["message"]
    assert "policy / jev / flow" in bad_type["message"]


def test_workflow_create_over_rpc_accepts_type(rpc: tuple[RpcServer, io.StringIO, Path]) -> None:
    """`workflow.create` 的 `type` 写进 `workflow.json` 清单，并在 items 里回给前端。"""
    server, out, ws = rpc

    created = _call(server, out, "workflow.create", {"name": "行为树", "type": "policy"})
    assert created["items"][0]["type"] == "policy"
    policy_root = ws / "行为树"
    manifest = json.loads((policy_root / library.MANIFEST_FILE).read_text(encoding="utf-8"))
    assert manifest["type"] == "policy"
    assert not (policy_root / library.GRAPH_FILE).exists(), "行为树目录里没有 graph.json"

    created = _call(server, out, "workflow.create", {"name": "自动", "type": "jev"})
    items = {item["name"]: item for item in created["items"]}
    assert items["自动"]["type"] == "jev"
    assert items["行为树"]["type"] == "policy", "已有工作流的类型不受影响"
    assert not (ws / "自动" / library.GRAPH_FILE).exists(), "Jev 目录里没有 graph.json"

    created = _call(server, out, "workflow.create", {"name": "流程"})
    items = {item["name"]: item for item in created["items"]}
    assert items["流程"]["type"] == "flow", "不传 type 时默认 flow"
    challenge = ws / "流程"
    assert (challenge / library.MANIFEST_FILE).is_file()
    assert (challenge / library.GRAPH_FILE).is_file(), "流程的内容在 graph.json"
    assert json.loads((challenge / library.MANIFEST_FILE).read_text(encoding="utf-8"))["type"] == "flow"
