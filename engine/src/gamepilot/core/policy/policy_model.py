"""策略 JSON → 运行时节点树（构建 + 校验）。

结构约定（`policy.json` 的 `policy` 段）：

    {
      "type": "sequence",
      "id": "root",
      "claim": ["input.pointer"],
      "params": {"memory": true},
      "children": [
        {"type": "skill", "id": "open", "params": {"name": "open", "action": {"type": "tap", "x": 0.5, "y": 0.5}}},
        {"type": "compare", "id": "ready", "params": {"key": "ready", "op": "eq", "value": true}}
      ]
    }

支持的节点类型（见 `NODE_SPECS` 注册表，新增节点 = 加一个 builder + 一行登记）：
- 根：`root`（透明入口，恰好 1 个子节点，只能出现在文档顶层；对齐 Unreal 的 Root）；
- 组合：`sequence`（params.memory）/ `selector` / `parallel`（params.mode=all|any）/
  `random_selector`（每拍随机顺序）/ `guard`（第一个子节点是条件，其余顺序执行）；
- 装饰：`timeout`（params.seconds）/ `retry`（params.retries、params.cooldown）/
  `cooldown`（params.seconds）/ `delay`（params.seconds）/ `until`（params.max_iterations）/
  `inverter`（取反）；
- 叶子：`skill`（params.action 必填、params.name 可选）/ `compare`（旧写法
  params.key、params.op、params.value；多图写法 params.items + params.mode）。

**顺序 / 优先级**：节点可带 `priority`（整数，默认 0，范围 -1000..1000）。构建时同级子节点按
`priority` 从大到小稳定排序（相同优先级保持文档里的先后顺序）：
- `sequence` / `selector` / `random_selector`：全部子节点参与排序；
- `guard`：条件（第 1 个）固定在首位，执行体（其余）按优先级排序；
- `parallel` / 装饰器 / 叶子：顺序无意义，保留原样。

校验是严格但只针对本模块认识的字段：未知的 params 键保持忽略（向前兼容），
结构错误一律抛 `PolicyValidationError`（中文原因，指出是哪个节点）。
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

from .policy_engine import (
    COMPARE_OPS,
    Compare,
    CompareItem,
    Cooldown,
    Delay,
    Guard,
    Inverter,
    Node,
    Parallel,
    PolicyValidationError,
    RandomSelector,
    ReactiveSelector,
    Retry,
    Root,
    Sequence,
    Skill,
    Timeout,
    Until,
)

#: priority 允许范围（越界按非法文档处理）
PRIORITY_MIN = -1000
PRIORITY_MAX = 1000

#: 子节点顺序参与 priority 排序的组合节点（guard 只排执行体，单独处理）
_PRIORITY_COMPOSITES = ("sequence", "selector", "random_selector")

Builder = Callable[[str, list[Node], dict[str, Any], tuple[str, ...], str], Node]


@dataclass(frozen=True)
class NodeSpec:
    """一个节点类型的完整定义：kind 决定子节点规则，builder 负责参数解析与实例化。"""

    type_name: str
    kind: str  # composite | decorator | leaf
    build: Builder


def _build_root(
    node_id: str, children: list[Node], params: dict[str, Any], claim: tuple[str, ...], where: str
) -> Node:
    del params, where
    return Root(node_id, children[0], claim=claim)


def _build_sequence(
    node_id: str, children: list[Node], params: dict[str, Any], claim: tuple[str, ...], where: str
) -> Node:
    return Sequence(node_id, children, memory=_bool_param(params, "memory", True, where), claim=claim)


def _build_selector(
    node_id: str, children: list[Node], params: dict[str, Any], claim: tuple[str, ...], where: str
) -> Node:
    del params, where
    return ReactiveSelector(node_id, children, claim=claim)


def _build_parallel(
    node_id: str, children: list[Node], params: dict[str, Any], claim: tuple[str, ...], where: str
) -> Node:
    return Parallel(node_id, children, mode=_mode_param(params, where), claim=claim)


def _build_random_selector(
    node_id: str, children: list[Node], params: dict[str, Any], claim: tuple[str, ...], where: str
) -> Node:
    del params, where
    return RandomSelector(node_id, children, claim=claim)


def _build_guard(
    node_id: str, children: list[Node], params: dict[str, Any], claim: tuple[str, ...], where: str
) -> Node:
    del params, where
    return Guard(node_id, children, claim=claim)


def _build_timeout(
    node_id: str, children: list[Node], params: dict[str, Any], claim: tuple[str, ...], where: str
) -> Node:
    return Timeout(node_id, children[0], _positive_number(params, "seconds", where), claim=claim)


def _build_retry(
    node_id: str, children: list[Node], params: dict[str, Any], claim: tuple[str, ...], where: str
) -> Node:
    return Retry(
        node_id,
        children[0],
        _non_negative_int(params, "retries", 0, where),
        cooldown=_non_negative_number(params, "cooldown", 0.0, where),
        claim=claim,
    )


def _build_cooldown(
    node_id: str, children: list[Node], params: dict[str, Any], claim: tuple[str, ...], where: str
) -> Node:
    return Cooldown(node_id, children[0], _positive_number(params, "seconds", where), claim=claim)


def _build_delay(
    node_id: str, children: list[Node], params: dict[str, Any], claim: tuple[str, ...], where: str
) -> Node:
    return Delay(node_id, children[0], _positive_number(params, "seconds", where, default=1.0), claim=claim)


def _build_until(
    node_id: str, children: list[Node], params: dict[str, Any], claim: tuple[str, ...], where: str
) -> Node:
    return Until(
        node_id,
        children[0],
        _non_negative_int(params, "max_iterations", 0, where, maximum=10000),
        claim=claim,
    )


def _build_inverter(
    node_id: str, children: list[Node], params: dict[str, Any], claim: tuple[str, ...], where: str
) -> Node:
    del params, where
    return Inverter(node_id, children[0], claim=claim)


def _build_skill(
    node_id: str, children: list[Node], params: dict[str, Any], claim: tuple[str, ...], where: str
) -> Node:
    del children
    return Skill(
        node_id,
        _action_of(params, where),
        name=_optional_str(params, "name", where),
        claim=claim,
    )


def _build_compare(
    node_id: str, children: list[Node], params: dict[str, Any], claim: tuple[str, ...], where: str
) -> Node:
    del children
    if "items" in params:
        return Compare(node_id, items=_compare_items(params, where), mode=_mode_param(params, where), claim=claim)
    key = _required_str(params, "key", where)
    return Compare(node_id, key, op=_compare_op(params, where), value=params.get("value"), claim=claim)


#: 节点注册表：新增节点只需实现 builder 并在这里登记（前端在 policy-meta.ts 同步登记）。
NODE_SPECS: dict[str, NodeSpec] = {
    "root": NodeSpec("root", "root", _build_root),
    "sequence": NodeSpec("sequence", "composite", _build_sequence),
    "selector": NodeSpec("selector", "composite", _build_selector),
    "parallel": NodeSpec("parallel", "composite", _build_parallel),
    "random_selector": NodeSpec("random_selector", "composite", _build_random_selector),
    "guard": NodeSpec("guard", "composite", _build_guard),
    "timeout": NodeSpec("timeout", "decorator", _build_timeout),
    "retry": NodeSpec("retry", "decorator", _build_retry),
    "cooldown": NodeSpec("cooldown", "decorator", _build_cooldown),
    "delay": NodeSpec("delay", "decorator", _build_delay),
    "until": NodeSpec("until", "decorator", _build_until),
    "inverter": NodeSpec("inverter", "decorator", _build_inverter),
    "skill": NodeSpec("skill", "leaf", _build_skill),
    "compare": NodeSpec("compare", "leaf", _build_compare),
}

#: `policy.json` 里允许的节点类型（注册表顺序即界面/文档顺序）
POLICY_TYPES: tuple[str, ...] = tuple(NODE_SPECS)


def node_spec(node_type: str) -> NodeSpec | None:
    """按类型取节点定义（未知类型返回 None，调用方决定怎么报错）。"""
    return NODE_SPECS.get(node_type)


def build_policy(payload: object) -> Node:
    """把策略 dict 构建成节点树；结构不合法时抛 `PolicyValidationError`。"""
    seen: set[str] = set()
    return _build_node(payload, seen, where="策略根节点", top=True)


def validate_policy(payload: object) -> None:
    """只校验结构、不返回节点树（RPC `policy.validate` 这类调用直接用）。"""
    build_policy(payload)


def _priority_of(raw: object, where: str) -> int:
    """节点优先级（默认为 0）；非整数 / 越界按非法文档处理。"""
    if not isinstance(raw, dict):
        return 0
    value = raw.get("priority", 0)
    if isinstance(value, bool) or not isinstance(value, int):
        raise PolicyValidationError(f"{where}的 priority 必须是整数，收到 {value!r}")
    if value < PRIORITY_MIN or value > PRIORITY_MAX:
        raise PolicyValidationError(f"{where}的 priority 必须在 {PRIORITY_MIN}..{PRIORITY_MAX}，收到 {value!r}")
    return value


def _ordered_children(node_type: str, children_raw: list[object], where: str) -> list[object]:
    """按 priority 稳定排序子节点；guard 的条件（第 1 个）固定在首位。"""
    if node_type == "guard" and children_raw:
        head, body = children_raw[0], children_raw[1:]
        ordered = sorted(
            enumerate(body), key=lambda item: (-_priority_of(item[1], f"{where}.children[{item[0] + 2}]"), item[0])
        )
        return [head, *(child for _, child in ordered)]
    if node_type in _PRIORITY_COMPOSITES:
        ordered = sorted(
            enumerate(children_raw),
            key=lambda item: (-_priority_of(item[1], f"{where}.children[{item[0] + 1}]"), item[0]),
        )
        return [child for _, child in ordered]
    return children_raw


def _validate_child_count(spec: NodeSpec, count: int, where: str) -> None:
    if spec.kind == "composite":
        if spec.type_name == "guard":
            if count < 2:
                raise PolicyValidationError(f"{where}（guard）至少需要两个子节点（条件 + 执行体）")
        elif count < 1:
            raise PolicyValidationError(f"{where}（{spec.type_name}）至少需要一个子节点")
    elif spec.kind == "decorator" and count != 1:
        raise PolicyValidationError(f"{where}（{spec.type_name}）必须恰好有一个子节点")
    elif spec.kind == "root" and count != 1:
        raise PolicyValidationError(f"{where}（root）必须恰好有 1 个子节点（当前 {count} 个）")
    elif spec.kind == "leaf" and count:
        raise PolicyValidationError(f"{where}（{spec.type_name}）是叶子节点，不能有 children")


def _build_node(raw: object, seen: set[str], *, where: str, top: bool = False) -> Node:
    if not isinstance(raw, dict):
        raise PolicyValidationError(f"{where}必须是对象")
    node_type = raw.get("type")
    spec = NODE_SPECS.get(node_type) if isinstance(node_type, str) else None
    if spec is None:
        supported = " / ".join(POLICY_TYPES)
        raise PolicyValidationError(f"{where}的 type 必须是 {supported}，收到 {node_type!r}")
    node_id = _required_str(raw, "id", where)
    if node_id in seen:
        raise PolicyValidationError(f"{where}的 id「{node_id}」重复（同一份策略里 id 必须唯一）")
    seen.add(node_id)
    claim = _claim_of(raw, where)
    params = _params_of(raw, where)
    children_raw = raw.get("children", [])
    if not isinstance(children_raw, list):
        raise PolicyValidationError(f"{where}的 children 必须是数组")
    _validate_child_count(spec, len(children_raw), where)
    if spec.type_name == "root" and not top:
        raise PolicyValidationError(f"{where}（root）只能作为策略文档的根节点")

    ordered = _ordered_children(spec.type_name, children_raw, where)
    children = [
        _build_node(child, seen, where=f"{where}的第 {index + 1} 个子节点") for index, child in enumerate(ordered)
    ]
    return spec.build(node_id, children, params, claim, where)


def _required_str(data: dict[str, Any], key: str, where: str) -> str:
    value = data.get(key)
    if not isinstance(value, str) or not value.strip():
        raise PolicyValidationError(f"{where}缺少非空字符串字段「{key}」")
    return value.strip()


def _optional_str(data: dict[str, Any], key: str, where: str) -> str:
    value = data.get(key, "")
    if not isinstance(value, str):
        raise PolicyValidationError(f"{where}的「{key}」必须是字符串，收到 {value!r}")
    return value


def _bool_param(params: dict[str, Any], key: str, default: bool, where: str) -> bool:
    value = params.get(key, default)
    if not isinstance(value, bool):
        raise PolicyValidationError(f"{where}的 params.{key} 必须是布尔值，收到 {value!r}")
    return value


def _mode_param(params: dict[str, Any], where: str) -> str:
    value = params.get("mode", "all")
    if value not in ("all", "any"):
        raise PolicyValidationError(f"{where}的 params.mode 必须是 all/any，收到 {value!r}")
    return str(value)


def _positive_number(params: dict[str, Any], key: str, where: str, *, default: float | None = None) -> float:
    value = _number(params, key, where, default=default)
    if not value > 0:
        raise PolicyValidationError(f"{where}的 params.{key} 必须大于 0，收到 {value!r}")
    return value


def _non_negative_number(params: dict[str, Any], key: str, default: float, where: str) -> float:
    value = _number(params, key, where, default=default)
    if value < 0:
        raise PolicyValidationError(f"{where}的 params.{key} 不能为负，收到 {value!r}")
    return value


def _number(params: dict[str, Any], key: str, where: str, *, default: float | None) -> float:
    if key not in params:
        if default is None:
            raise PolicyValidationError(f"{where}缺少 params.{key}")
        return default
    value = params[key]
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise PolicyValidationError(f"{where}的 params.{key} 必须是数字，收到 {value!r}")
    return float(value)


def _non_negative_int(params: dict[str, Any], key: str, default: int, where: str, *, maximum: int | None = None) -> int:
    value = params.get(key, default)
    if isinstance(value, bool) or not isinstance(value, int) or value < 0:
        raise PolicyValidationError(f"{where}的 params.{key} 必须是非负整数，收到 {value!r}")
    if maximum is not None and value > maximum:
        raise PolicyValidationError(f"{where}的 params.{key} 不能超过 {maximum}，收到 {value!r}")
    return value


def _compare_op(params: dict[str, Any], where: str) -> str:
    value = params.get("op", "eq")
    if value not in COMPARE_OPS:
        raise PolicyValidationError(f"{where}的 params.op 必须是 {' / '.join(COMPARE_OPS)}，收到 {value!r}")
    return str(value)


def _compare_items(params: dict[str, Any], where: str) -> tuple[CompareItem, ...]:
    """解析 compare 的多图写法：items 非空、每项 key 必填、op 默认 exists。"""
    raw_items = params.get("items")
    if not isinstance(raw_items, list) or not raw_items:
        raise PolicyValidationError(f"{where}的 params.items 必须是非空数组")
    items: list[CompareItem] = []
    for index, raw in enumerate(raw_items):
        position = f"{where}的 params.items 第 {index + 1} 项"
        if not isinstance(raw, dict):
            raise PolicyValidationError(f"{position}必须是对象")
        key = _required_str(raw, "key", position)
        op = raw.get("op", "exists")
        if op not in COMPARE_OPS:
            raise PolicyValidationError(f"{position}的 op 必须是 {' / '.join(COMPARE_OPS)}，收到 {op!r}")
        items.append(CompareItem(key=key, op=str(op), value=raw.get("value")))
    return tuple(items)


def _action_of(params: dict[str, Any], where: str) -> dict[str, Any]:
    action = params.get("action")
    if not isinstance(action, dict) or not action:
        raise PolicyValidationError(f"{where}的 params.action 必须是非空对象")
    return dict(action)


def _claim_of(raw: dict[str, Any], where: str) -> tuple[str, ...]:
    value = raw.get("claim", [])
    if not isinstance(value, list):
        raise PolicyValidationError(f"{where}的 claim 必须是字符串数组")
    keys: list[str] = []
    for item in value:
        if not isinstance(item, str) or not item.strip():
            raise PolicyValidationError(f"{where}的 claim 里必须是非空字符串，收到 {item!r}")
        keys.append(item.strip())
    return tuple(keys)


def _params_of(raw: dict[str, Any], where: str) -> dict[str, Any]:
    value = raw.get("params", {})
    if not isinstance(value, dict):
        raise PolicyValidationError(f"{where}的 params 必须是对象")
    return value
