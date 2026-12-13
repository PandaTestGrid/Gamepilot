"""`policy.json` 文档格式 / 校验 / 原子读写的单元测试（不启动引擎、不连设备）。"""

from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any

import pytest

from gamepilot.policy.policy import MAX_DEPTH, MAX_NODES, PolicyError, normalize_policy, policy_errors
from gamepilot.policy.store import has_policy, load_policy, policy_path, save_policy


def valid_policy() -> dict[str, Any]:
    """一份覆盖组合 / 装饰 / 叶子的合法策略（装饰器参数故意写 camelCase）。"""
    return {
        "version": 1,
        "name": "战斗策略",
        "root": {
            "id": "root",
            "type": "selector",
            "label": "战斗",
            "claim": ["input.pointer"],
            "children": [
                {"id": "dodge", "type": "skill", "params": {"action": {"type": "tap", "x": 0.5, "y": 0.5}}},
                {
                    "id": "attack",
                    "type": "cooldown",
                    "params": {"cooldownMs": 250},
                    "children": [
                        {
                            "id": "combo",
                            "type": "sequence",
                            "children": [
                                {"id": "aim", "type": "compare", "params": {"key": "enemy", "op": "eq"}},
                                {
                                    "id": "press",
                                    "type": "timeout",
                                    "params": {"timeoutMs": 800},
                                    "children": [{"id": "hit", "type": "skill", "params": {"action": {"type": "key"}}}],
                                },
                            ],
                        }
                    ],
                },
                {
                    "id": "guard",
                    "type": "retry",
                    "params": {"maxRetries": 5, "retryIntervalMs": 40},
                    "children": [{"id": "guard-hit", "type": "skill", "params": {"action": {"type": "key"}}}],
                },
            ],
        },
        "meta": {"author": "test"},
    }


def test_normalize_policy_keeps_tree_and_canonicalizes_params() -> None:
    document = normalize_policy(valid_policy())
    assert document["version"] == 1
    assert document["name"] == "战斗策略"
    assert document["meta"] == {"author": "test"}
    root = document["root"]
    assert root["id"] == "root" and root["type"] == "selector"
    assert root["claim"] == ["input.pointer"]
    attack = root["children"][1]
    assert attack["params"] == {"cooldown_ms": 250}
    press = attack["children"][0]["children"][1]
    assert press["params"] == {"timeout_ms": 800}
    guard = root["children"][2]
    assert guard["params"] == {"max_retries": 5, "retry_interval_ms": 40}
    # 叶子不带 children；组合/装饰保留 children
    assert "children" not in root["children"][0]
    assert "children" not in guard["children"][0]


def test_normalized_document_is_json_round_trip_stable() -> None:
    once = normalize_policy(valid_policy())
    twice = normalize_policy(json.loads(json.dumps(once)))
    assert once == twice


def test_decorator_defaults_are_not_written_back() -> None:
    document = normalize_policy(
        {
            "version": 1,
            "root": {
                "id": "root",
                "type": "retry",
                "children": [{"id": "leaf", "type": "skill"}],
            },
        }
    )
    assert document["root"]["params"] == {}
    assert "name" not in document and "meta" not in document


def test_bare_node_tree_is_wrapped_into_a_versioned_document() -> None:
    """运行时（core.policy_model.build_policy）直接吃节点树：存储层也接受并包成 v1 文档。"""
    document = normalize_policy(
        {
            "type": "sequence",
            "id": "root",
            "children": [{"type": "skill", "id": "open", "params": {"action": {"type": "tap"}}}],
        }
    )
    assert document["version"] == 1
    assert document["root"]["type"] == "sequence"
    assert document["root"]["id"] == "root"


def test_legacy_condition_type_is_normalized_to_compare() -> None:
    document = normalize_policy({"version": 1, "root": {"id": "root", "type": "condition", "params": {"key": "hp"}}})
    assert document["root"]["type"] == "compare"


def test_compare_multi_items_params_are_preserved(tmp_path: Path) -> None:
    """多图 compare 的 items/mode 属于运行时语义，存储层原样保留并支持读写往返。"""
    params = {
        "items": [
            {"key": "detections.金币"},
            {"key": "scores.血量", "op": "le", "value": 0.2},
        ],
        "mode": "all",
    }
    policy = {"version": 1, "root": {"id": "root", "type": "compare", "params": params}}
    saved = save_policy(str(tmp_path), policy)
    assert saved["root"]["params"] == params
    assert load_policy(str(tmp_path))["root"]["params"] == params
    assert normalize_policy(json.loads(json.dumps(saved))) == saved


def test_runtime_unit_families_are_accepted() -> None:
    """任务 6 的运行态写法：seconds / retries / cooldown（秒），存储层原样保留、不改单位。"""
    document = normalize_policy(
        {
            "version": 1,
            "root": {
                "id": "root",
                "type": "parallel",
                "children": [
                    {
                        "id": "try-attack",
                        "type": "retry",
                        "params": {"retries": 2, "cooldown": 0.5},
                        "children": [{"id": "hit", "type": "skill"}],
                    },
                    {
                        "id": "wait-pose",
                        "type": "timeout",
                        "params": {"seconds": 1.5},
                        "children": [{"id": "wait", "type": "skill"}],
                    },
                ],
            },
        }
    )
    retry = document["root"]["children"][0]
    assert retry["params"] == {"retries": 2, "cooldown": 0.5}
    timeout = document["root"]["children"][1]
    assert timeout["params"] == {"seconds": 1.5}


@pytest.mark.parametrize(
    ("mutate", "message"),
    [
        (lambda doc: doc.update(version=2), "version 必须是 1"),
        (lambda doc: doc.pop("version"), "version 必须是 1"),
        (lambda doc: doc.update(extra=1), "未知字段：extra"),
        (lambda doc: doc.update(root=None), "缺 root"),
        (lambda doc: doc.update(root=[]), "root 必须是对象"),
        (lambda doc: doc.pop("root"), "缺 root"),
    ],
)
def test_document_level_errors(mutate: Any, message: str) -> None:
    document = valid_policy()
    mutate(document)
    errors = policy_errors(document)
    assert any(message in error for error in errors), errors
    with pytest.raises(PolicyError):
        normalize_policy(document)


def test_duplicate_node_id_is_rejected() -> None:
    document = valid_policy()
    document["root"]["children"][0]["id"] = "root"
    assert any("id 重复" in error for error in policy_errors(document))


def test_unknown_node_type_and_fields_are_rejected() -> None:
    document = valid_policy()
    document["root"]["children"][0]["type"] = "decorator"
    document["root"]["children"][0]["extra"] = True
    errors = policy_errors(document)
    assert any("type 必须是" in error for error in errors), errors
    assert any("未知字段：extra" in error for error in errors), errors


@pytest.mark.parametrize(
    ("node", "message"),
    [
        ({"id": "bad id", "type": "skill"}, "id 必须是"),
        ({"id": "x" * 65, "type": "skill"}, "id 必须是"),
        ({"id": "root", "type": "sequence"}, "至少需要 1 个子节点"),
        ({"id": "root", "type": "sequence", "children": []}, "至少需要 1 个子节点"),
        (
            {"id": "root", "type": "retry", "children": []},
            "必须恰好有 1 个子节点",
        ),
        (
            {
                "id": "root",
                "type": "retry",
                "children": [
                    {"id": "a", "type": "skill"},
                    {"id": "b", "type": "skill"},
                ],
            },
            "必须恰好有 1 个子节点",
        ),
        (
            {"id": "root", "type": "skill", "children": [{"id": "a", "type": "skill"}]},
            "是叶子节点",
        ),
        ({"id": "root", "type": "compare", "label": 1}, "label 必须是字符串"),
        ({"id": "root", "type": "skill", "params": []}, "params 必须是对象"),
        ({"id": "root", "type": "skill", "label": "x" * 201}, "label 太长"),
        ({"id": "root", "type": "skill", "claim": "input.pointer"}, "claim 必须是字符串数组"),
        ({"id": "root", "type": "skill", "claim": ["input.pointer", ""]}, "claim 里必须是非空字符串"),
    ],
)
def test_node_level_errors(node: dict[str, Any], message: str) -> None:
    errors = policy_errors({"version": 1, "root": node})
    assert any(message in error for error in errors), errors


@pytest.mark.parametrize(
    ("kind", "params", "message"),
    [
        ({"type": "timeout"}, {}, "缺 timeout 的时长"),
        ({"type": "timeout"}, {"timeout_ms": 0}, "必须在 1..600000"),
        ({"type": "timeout"}, {"timeout_ms": True}, "必须是整数"),
        ({"type": "timeout"}, {"timeout_ms": "800"}, "必须是整数"),
        ({"type": "timeout"}, {"timeout_ms": 800, "seconds": 1}, "只能写一个"),
        ({"type": "timeout"}, {"seconds": 0}, "必须 > 0"),
        ({"type": "cooldown"}, {"cooldown_ms": -1}, "必须在 0..600000"),
        ({"type": "cooldown"}, {}, "缺 cooldown 的时长"),
        ({"type": "retry"}, {"max_retries": 101}, "必须在 0..100"),
        ({"type": "retry"}, {"retries": -1}, "必须在 0..100"),
        ({"type": "retry"}, {"max_retries": 1, "retries": 2}, "只能写一个"),
    ],
)
def test_decorator_param_errors(kind: dict[str, Any], params: dict[str, Any], message: str) -> None:
    node = {"id": "root", **kind, "params": params, "children": [{"id": "leaf", "type": "skill"}]}
    errors = policy_errors({"version": 1, "root": node})
    assert any(message in error for error in errors), errors


def test_alias_duplicate_is_rejected() -> None:
    node = {
        "id": "root",
        "type": "retry",
        "params": {"max_retries": 2, "maxRetries": 3},
        "children": [{"id": "leaf", "type": "skill"}],
    }
    errors = policy_errors({"version": 1, "root": node})
    assert any("写了多次" in error for error in errors), errors


def test_depth_and_node_count_limits() -> None:
    node: dict[str, Any] = {"id": "leaf", "type": "skill"}
    for index in range(MAX_DEPTH + 2):
        node = {"id": f"n{index}", "type": "sequence", "children": [node]}
    assert any("嵌套超过" in error for error in policy_errors({"version": 1, "root": node}))

    wide = {
        "id": "root",
        "type": "parallel",
        "children": [{"id": f"c{index}", "type": "skill"} for index in range(MAX_NODES + 1)],
    }
    assert any("节点数超过上限" in error for error in policy_errors({"version": 1, "root": wide}))


def test_non_json_serializable_params_are_rejected() -> None:
    document = {"version": 1, "root": {"id": "root", "type": "skill", "params": {"threshold": object()}}}
    with pytest.raises(PolicyError, match="不能写入 JSON"):
        normalize_policy(document)


def test_policy_path_and_has_policy(tmp_path: Path) -> None:
    assert policy_path("") == ""
    assert policy_path(str(tmp_path)) == str(tmp_path / "policy.json")
    assert not has_policy(str(tmp_path))
    save_policy(str(tmp_path), valid_policy())
    assert has_policy(str(tmp_path))


def test_save_and_load_round_trip(tmp_path: Path) -> None:
    saved = save_policy(str(tmp_path), valid_policy())
    assert saved == normalize_policy(valid_policy())
    on_disk = json.loads((tmp_path / "policy.json").read_text(encoding="utf-8"))
    assert on_disk == saved
    assert load_policy(str(tmp_path)) == saved
    # 原子写不能留下临时文件
    assert [item.name for item in tmp_path.iterdir()] == ["policy.json"]


def test_load_missing_file_returns_none(tmp_path: Path) -> None:
    assert load_policy(str(tmp_path)) is None


def test_load_rejects_broken_json(tmp_path: Path) -> None:
    (tmp_path / "policy.json").write_text("{not json", encoding="utf-8")
    with pytest.raises(PolicyError, match="不是合法 JSON"):
        load_policy(str(tmp_path))


def test_load_rejects_invalid_document(tmp_path: Path) -> None:
    (tmp_path / "policy.json").write_text(json.dumps({"version": 9}), encoding="utf-8")
    with pytest.raises(PolicyError, match="校验失败"):
        load_policy(str(tmp_path))


def test_save_refuses_to_overwrite_unreadable_file(tmp_path: Path) -> None:
    target = tmp_path / "policy.json"
    target.write_text("{broken", encoding="utf-8")
    before = target.read_bytes()
    with pytest.raises(PolicyError):
        save_policy(str(tmp_path), valid_policy())
    assert target.read_bytes() == before


def test_save_invalid_payload_keeps_previous_file(tmp_path: Path) -> None:
    save_policy(str(tmp_path), valid_policy())
    before = (tmp_path / "policy.json").read_bytes()
    with pytest.raises(PolicyError):
        save_policy(str(tmp_path), {"version": 1})
    assert (tmp_path / "policy.json").read_bytes() == before


def test_no_project_root_is_a_first_class_state() -> None:
    with pytest.raises(PolicyError, match="还没有选择工作流"):
        load_policy("")
    with pytest.raises(PolicyError, match="还没有选择工作流"):
        save_policy("", valid_policy())


def test_save_does_not_touch_graph_json(tmp_path: Path) -> None:
    graph = tmp_path / "graph.json"
    graph.write_text('{"flow": {"steps": []}}', encoding="utf-8")
    before = graph.read_bytes()
    save_policy(str(tmp_path), valid_policy())
    assert graph.read_bytes() == before
    assert os.path.isfile(tmp_path / "policy.json")


def extended_policy() -> dict[str, Any]:
    """覆盖新增节点类型的一份合法策略。"""
    return {
        "version": 1,
        "name": "扩展节点",
        "root": {
            "id": "root",
            "type": "guard",
            "children": [
                {"id": "ready", "type": "compare", "params": {"key": "detections.已就绪"}},
                {
                    "id": "loop",
                    "type": "until",
                    "params": {"max_iterations": 5},
                    "children": [
                        {
                            "id": "wait",
                            "type": "delay",
                            "params": {"seconds": 1.5},
                            "children": [
                                {
                                    "id": "pick",
                                    "type": "random_selector",
                                    "children": [
                                        {
                                            "id": "hit",
                                            "type": "skill",
                                            "params": {"action": {"type": "tap", "x": 0.5, "y": 0.5}},
                                        },
                                        {
                                            "id": "not-ready",
                                            "type": "inverter",
                                            "children": [
                                                {"id": "probe", "type": "compare", "params": {"key": "detections.就绪"}}
                                            ],
                                        },
                                    ],
                                }
                            ],
                        }
                    ],
                },
            ],
        },
    }


def test_extended_node_types_are_accepted() -> None:
    assert policy_errors(extended_policy()) == []
    document = normalize_policy(extended_policy())
    root = document["root"]
    assert root["type"] == "guard"
    assert root["children"][1]["type"] == "until"
    assert root["children"][1]["params"] == {"max_iterations": 5}


def test_extended_nodes_survive_save_load_round_trip(tmp_path: Path) -> None:
    saved = save_policy(str(tmp_path), extended_policy())
    loaded = load_policy(str(tmp_path))
    assert loaded == saved


@pytest.mark.parametrize(
    ("mutate", "message"),
    [
        (
            lambda payload: payload["root"].__setitem__("children", payload["root"]["children"][:1]),
            "至少需要 2 个子节点",
        ),
        (
            lambda payload: payload["root"]["children"][1]["children"][0]["children"][0]["children"][0].__setitem__(
                "children", [{"id": "extra", "type": "skill", "params": {"action": {"a": 1}}}]
            ),
            "叶子节点，不能有 children",
        ),
        (
            lambda payload: payload["root"]["children"][1]["params"].__setitem__("max_iterations", -1),
            "必须在 0..10000",
        ),
        (
            lambda payload: payload["root"]["children"][1]["children"][0]["params"].__setitem__("seconds", 0),
            "必须 > 0",
        ),
        (
            lambda payload: payload["root"]["children"][1].__setitem__("type", "loop"),
            "type 必须是",
        ),
    ],
)
def test_extended_node_errors(mutate: Any, message: str) -> None:
    payload = extended_policy()
    mutate(payload)
    assert any(message in error for error in policy_errors(payload))

def test_save_and_load_allow_incomplete_draft(tmp_path: Path) -> None:
    """结构没搭完的草稿也要实时存：存储层不拦，运行前才拦。"""
    draft = {"version": 1, "root": {"id": "root", "type": "selector", "children": []}}
    saved = save_policy(str(tmp_path), draft)
    assert saved["root"]["children"] == []
    assert load_policy(str(tmp_path)) == saved
    # 完整校验（运行前）仍然认为这份草稿不能跑
    assert any("至少需要 1 个子节点" in error for error in policy_errors(draft))


def test_save_allows_unconfigured_leaf_params(tmp_path: Path) -> None:
    draft = {
        "version": 1,
        "root": {
            "id": "root",
            "type": "sequence",
            "children": [{"id": "skill1", "type": "skill", "params": {}}],
        },
    }
    saved = save_policy(str(tmp_path), draft)
    assert load_policy(str(tmp_path)) == saved
    # 运行前（build_policy）会拦住没配动作的叶子
    from gamepilot.core.policy.policy_engine import PolicyValidationError
    from gamepilot.core.policy.policy_model import build_policy

    with pytest.raises(PolicyValidationError):
        build_policy(saved["root"])

def test_priority_round_trips_and_orders_children_at_build(tmp_path: Path) -> None:
    """priority 是显式同级顺序：存储层保留原样，构建运行时按优先级稳定排序。"""
    from gamepilot.core.policy.policy_model import build_policy

    doc = {
        "version": 1,
        "root": {
            "id": "root",
            "type": "selector",
            "children": [
                {"id": "low", "type": "skill", "priority": -3, "params": {"action": {"type": "click", "x": 0.5, "y": 0.5}}},
                {"id": "high", "type": "skill", "priority": 8, "params": {"action": {"type": "click", "x": 0.5, "y": 0.5}}},
                {"id": "mid", "type": "skill", "params": {"action": {"type": "click", "x": 0.5, "y": 0.5}}},
            ],
        },
    }
    saved = save_policy(str(tmp_path), doc)
    assert [(child["id"], child.get("priority", 0)) for child in saved["root"]["children"]] == [
        ("low", -3),
        ("high", 8),
        ("mid", 0),
    ]
    tree = build_policy(saved["root"])
    assert [child.id for child in tree.children] == ["high", "mid", "low"]


def test_priority_keeps_guard_condition_first(tmp_path: Path) -> None:
    from gamepilot.core.policy.policy_model import build_policy

    doc = {
        "version": 1,
        "root": {
            "id": "root",
            "type": "guard",
            "children": [
                {"id": "cond", "type": "compare", "priority": -100, "params": {"items": [{"key": "detections.x"}], "mode": "all"}},
                {"id": "step1", "type": "skill", "priority": 1, "params": {"action": {"type": "click", "x": 0.5, "y": 0.5}}},
                {"id": "step2", "type": "skill", "priority": 5, "params": {"action": {"type": "click", "x": 0.5, "y": 0.5}}},
            ],
        },
    }
    tree = build_policy(save_policy(str(tmp_path), doc)["root"])
    assert [child.id for child in tree.children] == ["cond", "step2", "step1"]


def test_priority_must_be_int_in_range(tmp_path: Path) -> None:
    bad = {
        "version": 1,
        "root": {
            "id": "root",
            "type": "selector",
            "children": [
                {"id": "child", "type": "skill", "priority": "high", "params": {"action": {"type": "click", "x": 0.5, "y": 0.5}}}
            ],
        },
    }
    with pytest.raises(PolicyError, match="priority"):
        save_policy(str(tmp_path), bad)
    bad["root"]["children"][0]["priority"] = 1001
    with pytest.raises(PolicyError, match="priority"):
        save_policy(str(tmp_path), bad)


def test_root_node_only_allowed_at_document_top(tmp_path: Path) -> None:
    bad = {
        "version": 1,
        "root": {
            "id": "root",
            "type": "sequence",
            "children": [{"id": "nested", "type": "root", "children": []}],
        },
    }
    with pytest.raises(PolicyError, match="只能作为策略文档的根节点"):
        save_policy(str(tmp_path), bad)


def test_root_node_draft_allows_missing_child_but_runtime_rejects(tmp_path: Path) -> None:
    """编辑中 Root 暂时为空也要能存草稿；运行时构建再拒绝。"""
    from gamepilot.core.policy.policy_engine import PolicyValidationError
    from gamepilot.core.policy.policy_model import build_policy

    saved = save_policy(str(tmp_path), {"version": 1, "root": {"id": "root", "type": "root", "children": []}})
    assert saved["root"]["type"] == "root"
    assert load_policy(str(tmp_path))["root"]["type"] == "root"
    with pytest.raises(PolicyValidationError, match="恰好有 1 个子节点"):
        build_policy(saved["root"])
