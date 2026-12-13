"""节点注册表契约：运行时 builder 注册表 ↔ 存储层类型白名单必须一致。

新增节点时只改 `core/policy/policy_model.py::NODE_SPECS` 和
`policy/policy.py::NODE_TYPES` 很容易漏一边，这里用测试兜住。
"""

from __future__ import annotations

from gamepilot.core.policy.policy_model import NODE_SPECS, POLICY_TYPES
from gamepilot.policy.policy import NODE_TYPES


def test_registry_matches_storage_whitelist() -> None:
    assert tuple(NODE_SPECS) == POLICY_TYPES
    # root 必须是第一个（文档入口）
    assert POLICY_TYPES[0] == "root"
    assert set(POLICY_TYPES) == set(NODE_TYPES)
    assert len(POLICY_TYPES) == 14


def test_every_node_spec_has_builder_and_kind() -> None:
    for type_name, spec in NODE_SPECS.items():
        assert spec.type_name == type_name
        assert spec.kind in {"root", "composite", "decorator", "leaf"}
        assert callable(spec.build)
