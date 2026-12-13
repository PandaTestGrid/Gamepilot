"""Root 节点：透明入口（对齐 Unreal 的 Root），只能位于文档顶层、恰好 1 个子节点。"""

from __future__ import annotations

import pytest

from gamepilot.core.policy.policy_engine import PolicyValidationError, Status, World
from gamepilot.core.policy.policy_model import build_policy


def _compare(node_id: str, *, value: bool = True) -> dict[str, object]:
    return {"id": node_id, "type": "compare", "params": {"key": "ready", "op": "eq", "value": value}}


def test_root_delegates_to_its_single_child() -> None:
    tree = build_policy({"id": "root", "type": "root", "children": [_compare("cond")]})
    assert tree.type_name == "root"
    world = World(blackboard={"ready": True})
    assert tree.tick(world) is Status.SUCCESS
    assert tree.children[0].status is Status.SUCCESS

    world_false = World(blackboard={"ready": False})
    assert tree.tick(world_false) is Status.FAILURE


def test_root_requires_exactly_one_child() -> None:
    with pytest.raises(PolicyValidationError, match="恰好有 1 个子节点"):
        build_policy({"id": "root", "type": "root", "children": []})
    with pytest.raises(PolicyValidationError, match="恰好有 1 个子节点"):
        build_policy({"id": "root", "type": "root", "children": [_compare("a"), _compare("b")]})


def test_root_only_allowed_at_document_top() -> None:
    doc = {
        "id": "root",
        "type": "sequence",
        "children": [
            {"id": "nested", "type": "root", "children": [_compare("cond")]},
        ],
    }
    with pytest.raises(PolicyValidationError, match="只能作为策略文档的根节点"):
        build_policy(doc)


def test_legacy_root_without_root_node_still_builds() -> None:
    """旧文件根是普通节点（还没被前端迁移）也要能构建运行。"""
    tree = build_policy({"id": "root", "type": "selector", "children": [_compare("cond")]})
    assert tree.type_name == "selector"
