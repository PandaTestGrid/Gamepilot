"""工作流磁盘布局（`workflow.json` 清单 + 按类型的内容文件）的迁移 / 拆分 / 往返测试。

布局的唯一事实在 `gamepilot.workflow_files`：

- `workflow.json`：清单，所有类型都有，也是工作流身份
  （version 2 / type / defaults / recognizers / variables）；
- `graph.json`：流程内容（version 1 / flow / nodes / edges）；
  行为树 / Jev 工作流目录里没有它；
- 老布局（只有 graph.json、清单字段混在里面）在**加载时**自动迁移。

全部在 `tmp_path` 上跑，不碰仓库里的 `workspaces/`。
"""

from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any

from gamepilot import library, workflow_files
from gamepilot.core.graph import Graph

COLOR_SPEC: dict[str, Any] = {
    "type": "color",
    "target_bgr": [10, 20, 30],
    "tolerance": 30,
    "min_pixels": 10,
}

TRIGGER_STEP = {"id": "trigger", "type": "schedule", "params": {"at": "09:00"}}
CLICK_STEP = {"id": "click", "type": "click", "params": {"by": "coord", "x": 0.5, "y": 0.5}}


def _read(path: Path) -> dict[str, Any]:
    return json.loads(path.read_text(encoding="utf-8"))


def test_ensure_type_marker_backfills_old_policy_without_touching_content(tmp_path: Path) -> None:
    """升级前建的行为树 / Jev 目录：补一份 `{}` 占位文件让目录一眼看出类型；有内容不动。"""
    root = tmp_path / "旧策略"
    root.mkdir()
    (root / workflow_files.MANIFEST_FILE).write_text(
        json.dumps({"version": 2, "type": "policy", "defaults": {}, "recognizers": {}, "variables": {}}),
        encoding="utf-8",
    )

    workflow_files.ensure_type_marker(str(root))
    assert _read(root / "policy.json") == {}

    (root / "policy.json").write_text('{"version": 1, "root": {}}', encoding="utf-8")
    workflow_files.ensure_type_marker(str(root))
    assert _read(root / "policy.json") == {"version": 1, "root": {}}
    # 流程目录不补 policy/jev 占位
    flow = tmp_path / "流程"
    flow.mkdir()
    (flow / workflow_files.MANIFEST_FILE).write_text(
        json.dumps({"version": 2, "type": "flow", "defaults": {}, "recognizers": {}, "variables": {}}),
        encoding="utf-8",
    )
    workflow_files.ensure_type_marker(str(flow))
    assert not (flow / "policy.json").exists() and not (flow / "jev.json").exists()


def _write_legacy(root: Path, payload: dict[str, Any]) -> Path:
    """写一个老布局工作流目录（只有 graph.json）。"""
    (root / "templates").mkdir(parents=True, exist_ok=True)
    (root / "graph.json").write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    return root


def _legacy_doc(**overrides: Any) -> dict[str, Any]:
    """老布局 graph.json：清单字段和内容混在一起。"""
    doc: dict[str, Any] = {
        "version": 1,
        "defaults": {"vote": 2, "tick_ms": 200, "workflow_note": "老备注", "workflow_type": "flow"},
        "recognizers": {"logo": dict(COLOR_SPEC)},
        "variables": {"点击X": {"type": "number", "value": 0.5}},
        "flow": {"steps": [TRIGGER_STEP, CLICK_STEP]},
        "nodes": [{"id": "main", "name": "主界面", "enter": ["logo"]}],
        "edges": [{"id": "e1", "when": "logo", "action": {"type": "click", "target": "logo"}}],
    }
    doc.update(overrides)
    return doc


def _snapshot(root: Path) -> dict[str, bytes]:
    """目录里所有文件的字节快照（用来断言"再加载一次内容不变"）。"""
    return {str(item.relative_to(root)): item.read_bytes() for item in sorted(root.rglob("*")) if item.is_file()}


# --------------------------------------------------------------------------- #
# 拆分：保存时清单与内容各归各的文件
# --------------------------------------------------------------------------- #


def test_save_splits_manifest_fields_from_flow_content(tmp_path: Path) -> None:
    root = tmp_path / "流程"
    graph = Graph.from_dict(
        {
            "type": "flow",
            "defaults": {"vote": 2, "tick_ms": 200, "workflow_note": "备注"},
            "recognizers": {"logo": dict(COLOR_SPEC)},
            "variables": {"点击X": {"type": "number", "value": 0.5}},
            "flow": {"steps": [TRIGGER_STEP, CLICK_STEP]},
            "nodes": [{"id": "main", "name": "主界面", "enter": ["logo"]}],
            "edges": [{"id": "e1", "when": "logo", "action": {"type": "click", "target": "logo"}}],
        },
        base_dir=str(root),
    )

    graph.save(str(root / workflow_files.GRAPH_FILE))

    manifest = _read(root / workflow_files.MANIFEST_FILE)
    content = _read(root / workflow_files.GRAPH_FILE)
    assert manifest["version"] == 2
    assert manifest["type"] == "flow"
    assert manifest["defaults"] == {"vote": 2, "tick_ms": 200, "workflow_note": "备注"}
    assert manifest["recognizers"]["logo"] == COLOR_SPEC
    assert manifest["variables"] == {"点击X": {"type": "number", "value": 0.5}}
    # 内容文件只放流程 / 老状态图：清单字段一个都不进
    assert content["version"] == 1
    assert [step["id"] for step in content["flow"]["steps"]] == ["trigger", "click"]
    assert [node["id"] for node in content["nodes"]] == ["main"]
    assert [edge["id"] for edge in content["edges"]] == ["e1"]
    for key in ("type", "defaults", "recognizers", "variables"):
        assert key not in content, f"graph.json 不该有清单字段 {key}"


def test_policy_save_never_writes_graph_json(tmp_path: Path) -> None:
    """行为树 / 无 flow 的保存：只写清单 + 内容文件，目录里不出现 graph.json。"""
    root = tmp_path / "行为树"
    graph = Graph.from_dict(
        {"type": "policy", "defaults": {"vote": 2}, "recognizers": {"logo": dict(COLOR_SPEC)}},
        base_dir=str(root),
    )

    graph.save(str(root / workflow_files.GRAPH_FILE))

    assert (root / workflow_files.MANIFEST_FILE).is_file()
    assert not (root / workflow_files.GRAPH_FILE).exists()
    assert _read(root / workflow_files.MANIFEST_FILE)["type"] == "policy"

    # 再读一次、再保存一次：仍然不该凭空冒出 graph.json
    reloaded = Graph.load_workflow(str(root))
    reloaded.save()

    assert not (root / workflow_files.GRAPH_FILE).exists()


# --------------------------------------------------------------------------- #
# 写盘往返：save → load → save 内容稳定、不丢字段
# --------------------------------------------------------------------------- #


def test_save_load_round_trip_preserves_the_merged_document(tmp_path: Path) -> None:
    root = tmp_path / "往返"
    original = Graph.from_dict(
        {
            "type": "flow",
            "defaults": {"vote": 3, "tick_ms": 250, "transition_timeout_ms": 4000, "workflow_note": "备注"},
            "recognizers": {"logo": dict(COLOR_SPEC)},
            "variables": {"点击X": {"type": "number", "value": 0.5}},
            "flow": {"steps": [TRIGGER_STEP, CLICK_STEP]},
            "nodes": [{"id": "main", "name": "主界面", "enter": ["logo"]}],
            "edges": [{"id": "e1", "when": "logo", "action": {"type": "click", "target": "logo"}}],
        },
        base_dir=str(root),
    )
    original.save(str(root / workflow_files.GRAPH_FILE))

    loaded = Graph.load_workflow(str(root))

    assert loaded.to_dict() == original.to_dict(), "往返后合并文档与保存前一致"
    assert loaded.workflow_type == "flow"


def test_saving_twice_is_stable(tmp_path: Path) -> None:
    root = tmp_path / "稳定"
    root.mkdir()
    graph = Graph.from_dict(
        {
            "type": "flow",
            "defaults": {"vote": 2},
            "recognizers": {"logo": dict(COLOR_SPEC)},
            "flow": {"steps": [TRIGGER_STEP]},
        },
        base_dir=str(root),
    )
    graph.save(str(root / workflow_files.GRAPH_FILE))
    first = _snapshot(root)

    Graph.load_workflow(str(root)).save()
    second = _snapshot(root)

    assert second == first, "save 两次不产生重复 / 丢字段"


# --------------------------------------------------------------------------- #
# 老布局自动迁移
# --------------------------------------------------------------------------- #


def test_legacy_graph_auto_migrates_into_manifest_and_content(tmp_path: Path) -> None:
    root = _write_legacy(tmp_path / "老工作流", _legacy_doc())

    graph = Graph.load_workflow(str(root))

    manifest = _read(root / workflow_files.MANIFEST_FILE)
    content = _read(root / workflow_files.GRAPH_FILE)
    assert graph.workflow_type == "flow"
    # 清单字段集中在 workflow.json；类型从 defaults.workflow_type 挪到清单的 type
    assert manifest["version"] == 2
    assert manifest["type"] == "flow"
    assert manifest["defaults"] == {"vote": 2, "tick_ms": 200, "workflow_note": "老备注"}
    assert "workflow_type" not in manifest["defaults"]
    assert manifest["recognizers"]["logo"] == COLOR_SPEC
    assert manifest["variables"] == {"点击X": {"type": "number", "value": 0.5}}
    # 流程 / 节点 / 边留在 graph.json
    assert content["version"] == 1
    assert [step["id"] for step in content["flow"]["steps"]] == ["trigger", "click"]
    assert [node["id"] for node in content["nodes"]] == ["main"]
    for key in ("type", "defaults", "recognizers", "variables"):
        assert key not in content, f"迁移后 graph.json 不该再混清单字段 {key}"
    # 内存里的图与迁移前一致
    assert set(graph.nodes) == {"main"}
    assert [edge.id for edge in graph.edges] == ["e1"]
    assert graph.specs["logo"] == COLOR_SPEC
    assert graph.variables["点击X"].value == 0.5


def test_legacy_migration_is_idempotent(tmp_path: Path) -> None:
    root = _write_legacy(tmp_path / "幂等", _legacy_doc())

    Graph.load_workflow(str(root))
    first = _snapshot(root)

    again = Graph.load_workflow(str(root))

    assert _snapshot(root) == first, "再加载一次不重写、不丢内容"
    assert again.to_dict()["flow"] == {"steps": [TRIGGER_STEP, CLICK_STEP]}


def test_legacy_policy_default_trigger_is_dropped_and_graph_json_removed(tmp_path: Path) -> None:
    """政策工作流里上一版自动塞的「定时触发」不算内容：迁移后 graph.json 被删掉。"""
    root = _write_legacy(
        tmp_path / "老行为树",
        {
            "version": 1,
            "defaults": {"workflow_type": "policy", "vote": 2},
            "recognizers": {"logo": dict(COLOR_SPEC)},
            "flow": {"steps": [TRIGGER_STEP]},
        },
    )
    (root / "policy.json").write_text("{}", encoding="utf-8")

    graph = Graph.load_workflow(str(root))

    manifest = _read(root / workflow_files.MANIFEST_FILE)
    assert graph.workflow_type == "policy"
    assert graph.flow is None, "policy 类型里默认定时触发丢弃"
    assert manifest["type"] == "policy"
    assert not (root / workflow_files.GRAPH_FILE).exists(), "只剩清单字段 → graph.json 删掉"
    assert (root / "policy.json").is_file(), "行为树内容文件保持不动"


def test_legacy_jev_with_real_flow_keeps_graph_json(tmp_path: Path) -> None:
    """Jev 类型但流程里有真实步骤：节点 / 流程是用户内容，迁移时保留 graph.json。"""
    root = _write_legacy(
        tmp_path / "老自动",
        _legacy_doc(defaults={"workflow_type": "jev", "vote": 2}),
    )
    (root / "jev.json").write_text("{}", encoding="utf-8")

    graph = Graph.load_workflow(str(root))

    assert graph.workflow_type == "jev"
    assert graph.flow is not None, "真实步骤不能丢"
    content = _read(root / workflow_files.GRAPH_FILE)
    assert [step["id"] for step in content["flow"]["steps"]] == ["trigger", "click"]
    assert _read(root / workflow_files.MANIFEST_FILE)["type"] == "jev"


def test_list_workflows_migrates_legacy_directories(tmp_path: Path) -> None:
    root = _write_legacy(tmp_path / "老流程", _legacy_doc(defaults={"vote": 2}))

    item = library.list_workflows(str(tmp_path))[0]

    assert item["type"] == "flow"
    assert (item["nodes"], item["edges"], item["recognizers"]) == (1, 1, 1)
    assert (root / workflow_files.MANIFEST_FILE).is_file(), "列举会顺带迁移成新布局"
    assert (root / workflow_files.GRAPH_FILE).is_file()


def test_read_type_does_not_touch_the_disk(tmp_path: Path) -> None:
    """`read_type` 只读不迁移（列表兜底路径用它，不能因为读一次就改盘）。"""
    root = _write_legacy(tmp_path / "只读", _legacy_doc(defaults={"workflow_type": "policy", "vote": 2}))

    assert workflow_files.read_type(str(root)) == "policy"
    assert not (root / workflow_files.MANIFEST_FILE).exists()
    assert (root / workflow_files.GRAPH_FILE).is_file()


def test_existing_files_lists_only_the_files_actually_present(tmp_path: Path) -> None:
    """报错文案用 `existing_files`：按目录里真实存在的清单 / 内容文件列出，不硬写文件名。"""
    flow = Path(library.create_workflow(str(tmp_path), "流程"))
    assert workflow_files.existing_files(str(flow)) == [
        str(flow / workflow_files.MANIFEST_FILE),
        str(flow / workflow_files.GRAPH_FILE),
    ]

    policy = Path(library.create_workflow(str(tmp_path), "行为树", "policy"))
    (policy / "policy.json").write_text("{}", encoding="utf-8")
    assert workflow_files.existing_files(str(policy)) == [
        str(policy / workflow_files.MANIFEST_FILE),
        str(policy / "policy.json"),
    ]

    assert workflow_files.existing_files("") == []
    empty = tmp_path / "空目录"
    empty.mkdir()
    assert workflow_files.existing_files(str(empty)) == [str(empty / workflow_files.MANIFEST_FILE)]


# --------------------------------------------------------------------------- #
# 身份 / 删除
# --------------------------------------------------------------------------- #


def test_manifest_is_the_identity_for_non_flow_workflows(tmp_path: Path) -> None:
    """行为树 / Jev 目录只有清单：删掉它就（在不迁移的前提下）不再算工作流。"""
    root = Path(library.create_workflow(str(tmp_path), "行为树", "policy"))
    assert library.has_workflow(str(root))

    os.unlink(root / workflow_files.MANIFEST_FILE)

    assert not library.has_workflow(str(root))
    assert library.list_workflows(str(tmp_path)) == []


def test_legacy_graph_json_alone_still_counts_as_a_workflow(tmp_path: Path) -> None:
    """老布局兼容期：没有清单、只有 graph.json 的目录仍算工作流（加载时迁移）。"""
    root = _write_legacy(tmp_path / "老目录", _legacy_doc(defaults={"vote": 2}))

    assert library.has_workflow(str(root))
    assert [item["name"] for item in library.list_workflows(str(tmp_path))] == ["老目录"]
    assert (root / workflow_files.MANIFEST_FILE).is_file()


def test_remove_dir_deletes_the_manifest_first(tmp_path: Path) -> None:
    """`remove_dir` 先删清单（身份）：中途删不动剩下文件时，目录也不再是工作流。"""
    root = Path(library.create_workflow(str(tmp_path), "斗技"))

    library.remove_dir(str(root), "工作流目录")

    assert not root.exists()
    assert library.list_workflows(str(tmp_path)) == []


# --------------------------------------------------------------------------- #
# 自我修复：旧前端给行为树 / Jev 补的默认触发 graph.json
# --------------------------------------------------------------------------- #


def test_load_drops_bug_seeded_default_flow_graph_for_non_flow_workflow(tmp_path: Path) -> None:
    """旧前端 bug 会给没有 flow 的图补 `{id:trigger,type:manual}` 并 graph.save。

    行为树 / Jev 工作流因此多出一份只含触发块的 graph.json —— 加载时要清掉；
    如果里面真有用户步骤，则必须保留（不丢数据）。
    """
    root = Path(library.create_workflow(str(tmp_path), "行为树", "policy"))
    graph_file = root / workflow_files.GRAPH_FILE
    graph_file.write_text(
        json.dumps({"version": 1, "flow": {"steps": [{"id": "trigger", "type": "manual", "params": {}}]}}),
        encoding="utf-8",
    )

    graph = Graph.load_workflow(str(root))

    assert graph.workflow_type == "policy"
    assert graph.flow is None, "只含触发块的 flow 不算内容"
    assert not graph_file.exists(), "行为树目录里的 graph.json 应被清掉"

    # 真有用户步骤：保留内容文件，不能删
    graph_file.write_text(
        json.dumps(
            {
                "version": 1,
                "flow": {
                    "steps": [
                        {"id": "trigger", "type": "manual", "params": {}},
                        {"id": "s1", "type": "click", "params": {"by": "coord", "x": 0.5, "y": 0.5}},
                    ]
                },
            }
        ),
        encoding="utf-8",
    )

    graph = Graph.load_workflow(str(root))

    assert graph.flow is not None and len(graph.flow["steps"]) == 2
    assert graph_file.is_file(), "真实流程内容必须保留"


# --------------------------------------------------------------------------- #
# 类型纠正：有真实流程的老工作流，不能被 side document 推断成行为树 / Jev
# --------------------------------------------------------------------------- #


def test_infer_type_prefers_real_flow_over_side_documents(tmp_path: Path) -> None:
    """老工作流既有真实步骤链、又留着 jev.json / policy.json：它一直是流程工作流。"""
    root = _write_legacy(
        tmp_path / "探索",
        {
            "version": 1,
            "defaults": {"vote": 2},  # 没有显式 workflow_type
            "recognizers": {"logo": dict(COLOR_SPEC)},
            "flow": {"steps": [TRIGGER_STEP, CLICK_STEP]},
        },
    )
    (root / "jev.json").write_text("{}", encoding="utf-8")
    (root / "policy.json").write_text("{}", encoding="utf-8")

    graph = Graph.load_workflow(str(root))

    assert graph.workflow_type == "flow", "有真实流程就是流程工作流，不能按 side document 推断"
    assert _read(root / workflow_files.MANIFEST_FILE)["type"] == "flow"
    assert (root / workflow_files.GRAPH_FILE).is_file()


def test_load_corrects_wrong_type_when_real_flow_exists(tmp_path: Path) -> None:
    """早期迁移把带真实流程的工作流误判成 jev：加载时按内容纠正回 flow，并写回清单。"""
    root = Path(library.create_workflow(str(tmp_path), "探索"))
    (root / "jev.json").write_text("{}", encoding="utf-8")
    manifest = _read(root / workflow_files.MANIFEST_FILE)
    manifest["type"] = "jev"
    (root / workflow_files.MANIFEST_FILE).write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    (root / workflow_files.GRAPH_FILE).write_text(
        json.dumps(
            {
                "version": 1,
                "flow": {
                    "steps": [
                        {"id": "trigger", "type": "manual", "params": {}},
                        {"id": "s1", "type": "click", "params": {"by": "coord", "x": 0.5, "y": 0.5}},
                    ]
                },
            }
        ),
        encoding="utf-8",
    )

    graph = Graph.load_workflow(str(root))

    assert graph.workflow_type == "flow"
    assert _read(root / workflow_files.MANIFEST_FILE)["type"] == "flow", "纠正后的类型要写回清单"
    assert (root / workflow_files.GRAPH_FILE).is_file()


def test_load_recovers_to_jev_when_flow_has_no_real_content(tmp_path: Path) -> None:
    """旧 bug 把 Jev 工作流写成 flow + 空 graph.json：没有真实流程内容 → 恢复成 Jev 并清掉 graph.json。"""
    root = Path(library.create_workflow(str(tmp_path), "消消乐", "jev"))
    manifest = _read(root / workflow_files.MANIFEST_FILE)
    manifest["type"] = "flow"
    (root / workflow_files.MANIFEST_FILE).write_text(json.dumps(manifest, ensure_ascii=False), encoding="utf-8")
    (root / workflow_files.GRAPH_FILE).write_text(json.dumps({"version": 1, "flow": {"steps": []}}), encoding="utf-8")
    (root / "jev.json").write_text(
        json.dumps(
            {
                "version": 1,
                "goal": "消消乐",
                "recognizers": [],
                "intervalMs": 800,
                "confidence": 0.55,
                "maxSteps": 40,
                "actions": [],
                "questions": [],
            }
        ),
        encoding="utf-8",
    )

    graph = Graph.load_workflow(str(root))

    assert graph.workflow_type == "jev"
    assert _read(root / workflow_files.MANIFEST_FILE)["type"] == "jev", "类型要恢复并写回清单"
    assert not (root / workflow_files.GRAPH_FILE).exists(), "空 graph.json 要清掉：一个目录只留一种内容"
    assert (root / "jev.json").is_file()


def test_load_recovers_to_policy_when_flow_is_only_a_default_trigger(tmp_path: Path) -> None:
    """清单被写成 flow、graph.json 只有自动触发块、同目录有真实 policy.json → 恢复成行为树。"""
    root = Path(library.create_workflow(str(tmp_path), "策略", "policy"))
    manifest = _read(root / workflow_files.MANIFEST_FILE)
    manifest["type"] = "flow"
    (root / workflow_files.MANIFEST_FILE).write_text(json.dumps(manifest, ensure_ascii=False), encoding="utf-8")
    (root / workflow_files.GRAPH_FILE).write_text(
        json.dumps({"version": 1, "flow": {"steps": [TRIGGER_STEP]}}), encoding="utf-8"
    )
    (root / "policy.json").write_text(
        json.dumps(
            {
                "version": 1,
                "root": {
                    "id": "p1",
                    "type": "compare",
                    "params": {"items": [{"key": "detections.logo"}]},
                },
            }
        ),
        encoding="utf-8",
    )

    graph = Graph.load_workflow(str(root))

    assert graph.workflow_type == "policy"
    assert _read(root / workflow_files.MANIFEST_FILE)["type"] == "policy"
    assert not (root / workflow_files.GRAPH_FILE).exists()
    assert (root / "policy.json").is_file()


# --------------------------------------------------------------------------- #
# 混类型目录：加载时清掉"空的另一类型文档"（老版本编辑器对所有工作流开放留下的）
# --------------------------------------------------------------------------- #


def test_load_cleans_empty_foreign_documents(tmp_path: Path) -> None:
    """流程工作流里遗留的默认 jev.json / 空 policy.json 是空残留，加载时清掉。"""
    root = Path(library.create_workflow(str(tmp_path), "魂土1"))
    # 真实流程内容：类型必须保持 flow（否则会被当成"误写成 flow 的 Jev 工作流"恢复类型）
    (root / workflow_files.GRAPH_FILE).write_text(
        json.dumps({"version": 1, "flow": {"steps": [TRIGGER_STEP, CLICK_STEP]}}), encoding="utf-8"
    )
    (root / "jev.json").write_text(
        json.dumps(
            {
                "version": 1,
                "goal": "",
                "recognizers": [],
                "intervalMs": 800,
                "confidence": 0.55,
                "maxSteps": 200,
                "actions": [],
                "questions": [
                    {
                        "id": "jq_1",
                        "type": "choice",
                        "instructions": "要做什么？",
                        "options": {"kind": "fixed", "items": [{"value": "option-1", "label": "选项 1"}]},
                    }
                ],
            },
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )
    (root / "policy.json").write_text("{}", encoding="utf-8")

    graph = Graph.load_workflow(str(root))

    assert graph.workflow_type == "flow"
    assert not (root / "jev.json").exists(), "没有 goal / actions 的默认 Jev 文档不是用户数据"
    assert not (root / "policy.json").exists(), "空 policy 占位不是用户数据"
    assert (root / workflow_files.GRAPH_FILE).is_file(), "本类型内容文件不能动"
    assert (root / workflow_files.MANIFEST_FILE).is_file()


def test_load_keeps_non_empty_foreign_documents(tmp_path: Path) -> None:
    """有真实内容的外来文档是用户数据：加载时只清空残留，不能顺手删掉它。"""
    root = Path(library.create_workflow(str(tmp_path), "魂土1"))
    (root / workflow_files.GRAPH_FILE).write_text(
        json.dumps({"version": 1, "flow": {"steps": [TRIGGER_STEP, CLICK_STEP]}}), encoding="utf-8"
    )
    (root / "jev.json").write_text(
        json.dumps({"version": 1, "goal": "自动刷图", "recognizers": [], "actions": []}), encoding="utf-8"
    )
    (root / "policy.json").write_text(
        json.dumps({"version": 1, "root": {"id": "p", "type": "sequence"}}), encoding="utf-8"
    )

    Graph.load_workflow(str(root))

    assert (root / "jev.json").is_file()
    assert (root / "policy.json").is_file()
