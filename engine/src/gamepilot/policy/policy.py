"""策略树 `policy.json` 的文档格式与结构校验（与 `graph.json` 完全独立）。

`policy.json` 放在**工作流目录**（`Project.root`）下、与 `graph.json` 平级；本模块只负责
「文件里写什么、什么算合法」，不含运行态（运行时在 `core/policy_*`），也不读写 graph.json。

文件是一份**带版本的文档**（便于以后迁移；`root` 才是运行时吃的那棵树）：

    {
      "version": 1,
      "name": "战斗策略",
      "root": {
        "id": "root",
        "type": "selector",
        "claim": ["input.pointer"],
        "children": [
          {"id": "dodge", "type": "skill", "params": {"action": {"type": "tap", "x": 0.5, "y": 0.5}}},
          {"id": "attack", "type": "sequence", "children": []}
        ]
      },
      "meta": {}
    }

为了和运行时（`core/policy_model.py` 直接吃节点树）对接，`normalize_policy` 也接受**裸节点树**
（顶层就是 `type`/`id`/`children`）：会包成上面的文档形状，`root` = 那棵树。

节点类型：

- 组合：`sequence` / `selector` / `parallel` / `random_selector` —— `children` 至少 1 个；
  `guard`（守卫）—— `children` 至少 2 个（第一个是条件，其余顺序执行）；
- 装饰：`retry` / `timeout` / `cooldown` / `delay` / `until` / `inverter` —— 有且只有一个 `children`；
- 叶子：`compare` / `skill` —— 不能有 `children`；`params` 由运行时解释。

装饰器参数（两种单位都收，落盘**不跨单位改写**，写哪种就是哪种）：

- `retry`：`max_retries` 或运行时写法 `retries`（整数 ≥0，不能同时写）、
  `retry_interval_ms`（毫秒整数 ≥0）、`cooldown`（秒，数字 ≥0）；
- `timeout`：`timeout_ms`（毫秒整数 >0）**或** `seconds`（秒，数字 >0），二选一；
- `cooldown`：`cooldown_ms`（毫秒整数 ≥0）**或** `seconds`（秒，数字 ≥0），二选一。

camelCase 别名（`maxRetries` / `timeoutMs` / `cooldownMs` / `retryIntervalMs`）会换成 snake_case；
`condition` 视为 `compare` 的旧写法并规范化。其余 `params` 键原样保留（运行时自有语义）。

校验分两档：
- **完整校验**（`policy_errors` / `normalize_policy(..., runnable=True)`，运行前和 `policy.validate` 用）：
  未知字段、重复 id、非法类型、结构没搭完（组合节点没子节点等）、参数缺字段/越界都报错；
- **草稿校验**（存储层 `normalize_policy(..., runnable=False)`，保存/读取 `policy.json` 用）：
  只拦「文件/数据本身坏了」（非对象、未知字段、非法 id/type、重复 id、超深/超量、JSON 不可写），
  允许结构没搭完的半成品——编辑器实时保存不被拦；运行策略时再按完整校验拦住并给出原因。

缺省值（如 retry 默认次数）属于运行时语义，存储层不写回文件，避免读一遍再写就把用户文档改了。
"""

from __future__ import annotations

import json
import math
import re
from typing import Any

__all__ = [
    "COMPOSITE_TYPES",
    "DECORATOR_PARAM_ALIASES",
    "DECORATOR_TYPES",
    "LEAF_TYPES",
    "MAX_DEPTH",
    "MAX_NODES",
    "NODE_TYPES",
    "POLICY_FILE",
    "POLICY_VERSION",
    "PolicyError",
    "normalize_policy",
    "policy_errors",
]

#: policy.json 的文件名（与 workflow_files.GRAPH_FILE 平级，互不影响）
POLICY_FILE = "policy.json"
#: 当前文档版本；不兼容的新格式才递增
POLICY_VERSION = 1

#: 运行时认识的节点类型（组合 / 装饰 / 叶子）
NODE_TYPES = (
    "root",
    "sequence",
    "selector",
    "parallel",
    "random_selector",
    "guard",
    "retry",
    "timeout",
    "cooldown",
    "delay",
    "until",
    "inverter",
    "compare",
    "skill",
)
COMPOSITE_TYPES = ("sequence", "selector", "parallel", "random_selector", "guard")
DECORATOR_TYPES = ("retry", "timeout", "cooldown", "delay", "until", "inverter")
LEAF_TYPES = ("compare", "skill")
#: 旧写法 → 规范类型（规范化时静默替换）
TYPE_ALIASES = {"condition": "compare"}

#: 文档里允许的一级字段
DOCUMENT_KEYS = ("version", "name", "root", "meta")
#: 节点上允许的字段（`claim` = 资源声明，交给仲裁层解释）
NODE_KEYS = ("id", "type", "label", "params", "children", "claim", "priority")

#: 节点优先级允许范围（同级排序用；默认 0，越界按非法文档处理）
PRIORITY_MIN = -1000
PRIORITY_MAX = 1000

MAX_DEPTH = 64
MAX_NODES = 2000
MAX_ID_LENGTH = 64
MAX_LABEL_LENGTH = 200
MAX_NAME_LENGTH = 120
MAX_MS = 600_000
MAX_RETRIES = 100

_ID_PATTERN = re.compile(rf"^[A-Za-z0-9_.:-]{{1,{MAX_ID_LENGTH}}}$")

#: 规范名 ← 同义 camelCase 别名（同一份文档里两种写法不能并存）
DECORATOR_PARAM_ALIASES: dict[str, dict[str, tuple[str, ...]]] = {
    "retry": {
        "max_retries": ("max_retries", "maxRetries"),
        "retry_interval_ms": ("retry_interval_ms", "retryIntervalMs"),
    },
    "timeout": {"timeout_ms": ("timeout_ms", "timeoutMs")},
    "cooldown": {"cooldown_ms": ("cooldown_ms", "cooldownMs")},
}


class PolicyError(ValueError):
    """`policy.json` 结构不合法（读、写、校验都抛这个）。"""


def policy_errors(raw: object) -> list[str]:
    """完整校验一份 policy 文档（或裸节点树），返回全部错误（空表 = 能跑）。"""
    document, errors = _validate(raw, runnable=True)
    # Explicit validation checks execution schemas; normalization remains compatible
    # with structurally complete templates whose action parameters are unfinished.
    from ..core.policy.policy_execution import parse_action

    stack = [document.get("root", {})]
    while stack:
        node = stack.pop()
        if node.get("type") == "skill" and "action" in node.get("params", {}):
            try:
                parse_action(node["params"]["action"])
            except ValueError as error:
                errors.append(f"节点「{node.get('id', '?')}」的 action 不合法：{error}")
        stack.extend(node.get("children", []))
    return errors


def normalize_policy(raw: object, *, runnable: bool = True) -> dict[str, Any]:
    """规范化：换规范名/旧类型名、去掉空字段；不合法抛 `PolicyError`。

    `runnable=False` 用于存储层：允许结构没搭完的草稿（保存/读取 policy.json），
    运行时（`policy.run.start` / `policy.validate`）仍用默认的完整校验。
    """
    document, errors = _validate(raw, runnable=runnable)
    if errors:
        detail = "；".join(errors[:12]) + ("（还有更多）" if len(errors) > 12 else "")
        raise PolicyError(f"policy 校验失败：{detail}")
    return document


def _validate(raw: object, *, runnable: bool) -> tuple[dict[str, Any], list[str]]:
    errors: list[str] = []
    document = _build_document(raw, errors, runnable)
    if not errors:
        try:
            json.dumps(document, ensure_ascii=False, allow_nan=False)
        except (TypeError, ValueError) as error:
            errors.append(f"文档里有不能写入 JSON 的值（{error}）")
    return document, errors


def _build_document(raw: object, errors: list[str], runnable: bool) -> dict[str, Any]:
    if not isinstance(raw, dict):
        errors.append("policy 必须是对象")
        return {}
    # 运行时直接给节点树（core.policy_model.build_policy 的形状）：整体包成 v1 文档
    if "root" not in raw and isinstance(raw.get("type"), str):
        document: dict[str, Any] = {"version": POLICY_VERSION}
        seen: set[str] = set()
        counter = [0]
        document["root"] = _build_node(raw, "root", 1, seen, counter, errors, runnable)
        return document
    unknown = sorted(set(raw) - set(DOCUMENT_KEYS))
    if unknown:
        errors.append(f"未知字段：{', '.join(unknown)}")
    version = raw.get("version")
    if type(version) is not int or version != POLICY_VERSION:
        errors.append(f"version 必须是 {POLICY_VERSION}（收到 {version!r}）")
    document = {"version": POLICY_VERSION}

    name = raw.get("name")
    if name is not None:
        if not isinstance(name, str):
            errors.append("name 必须是字符串")
        elif len(name) > MAX_NAME_LENGTH:
            errors.append(f"name 太长（最多 {MAX_NAME_LENGTH} 字）")
        else:
            document["name"] = name

    meta = raw.get("meta")
    if meta is not None:
        if not isinstance(meta, dict):
            errors.append("meta 必须是对象")
        else:
            document["meta"] = meta

    root = raw.get("root")
    if root is None:
        errors.append("缺 root（策略树根节点）")
        return document
    seen = set()
    counter = [0]
    document["root"] = _build_node(root, "root", 1, seen, counter, errors, runnable)
    return document


def _build_node(
    raw: object,
    where: str,
    depth: int,
    seen: set[str],
    counter: list[int],
    errors: list[str],
    runnable: bool,
) -> dict[str, Any]:
    if not isinstance(raw, dict):
        errors.append(f"{where} 必须是对象")
        return {}
    counter[0] += 1
    if depth > MAX_DEPTH:
        errors.append(f"{where} 嵌套超过 {MAX_DEPTH} 层")
        return {}
    if counter[0] > MAX_NODES:
        errors.append(f"节点数超过上限 {MAX_NODES}")
        return {}
    unknown = sorted(set(raw) - set(NODE_KEYS))
    if unknown:
        errors.append(f"{where} 有未知字段：{', '.join(unknown)}")

    node: dict[str, Any] = {}
    node_id = raw.get("id")
    if not isinstance(node_id, str) or not _ID_PATTERN.match(node_id):
        errors.append(f"{where}.id 必须是 1..{MAX_ID_LENGTH} 位字母/数字/_/./:/-")
    elif node_id in seen:
        errors.append(f"节点 id 重复：{node_id}")
    else:
        seen.add(node_id)
        node["id"] = node_id

    kind = raw.get("type")
    if isinstance(kind, str):
        kind = TYPE_ALIASES.get(kind, kind)
    if not isinstance(kind, str) or kind not in NODE_TYPES:
        errors.append(f"{where}.type 必须是 {' / '.join(NODE_TYPES)} 之一（收到 {raw.get('type')!r}）")
        kind = None
    else:
        node["type"] = kind

    label = raw.get("label")
    if label is not None:
        if not isinstance(label, str):
            errors.append(f"{where}.label 必须是字符串")
        elif len(label) > MAX_LABEL_LENGTH:
            errors.append(f"{where}.label 太长（最多 {MAX_LABEL_LENGTH} 字）")
        else:
            node["label"] = label

    claim = _build_claim(raw.get("claim"), where, errors)
    if claim:
        node["claim"] = claim

    priority = raw.get("priority", 0)
    if isinstance(priority, bool) or not isinstance(priority, (int, float)) or priority != int(priority):
        errors.append(f"{where}.priority 必须是整数（收到 {priority!r}）")
    elif int(priority) < PRIORITY_MIN or int(priority) > PRIORITY_MAX:
        errors.append(f"{where}.priority 必须在 {PRIORITY_MIN}..{PRIORITY_MAX}（收到 {priority!r}）")
    elif "priority" in raw or int(priority) != 0:
        node["priority"] = int(priority)

    node["params"] = _build_params(kind, raw.get("params", {}), where, errors, runnable)

    children_raw = raw.get("children")
    children: list[dict[str, Any]] = []
    if children_raw is not None:
        if not isinstance(children_raw, list):
            errors.append(f"{where}.children 必须是数组")
        else:
            for index, child in enumerate(children_raw):
                children.append(
                    _build_node(child, f"{where}.children[{index}]", depth + 1, seen, counter, errors, runnable)
                )

    if kind == "root":
        # 根节点只能出现在文档顶层，且恰好挂 1 个顶层逻辑节点（透明入口）
        if where != "root":
            errors.append(f"{where}（root）只能作为策略文档的根节点")
        elif runnable and len(children) != 1:
            errors.append(f"{where}（root）必须恰好有 1 个子节点（当前 {len(children)} 个）")
        node["children"] = children
    elif kind in COMPOSITE_TYPES:
        if runnable and not children:
            errors.append(f"{where}（{kind}）至少需要 1 个子节点")
        elif runnable and kind == "guard" and len(children) < 2:
            errors.append(f"{where}（guard）至少需要 2 个子节点（条件 + 执行体）")
        node["children"] = children
    elif kind in DECORATOR_TYPES:
        if runnable and len(children) != 1:
            errors.append(f"{where}（{kind}）必须恰好有 1 个子节点（当前 {len(children)} 个）")
        node["children"] = children
    elif kind in LEAF_TYPES:
        # 叶子挂 children 属于数据本身坏了（编辑器不会产生），草稿档也拦。
        if children:
            errors.append(f"{where}（{kind}）是叶子节点，不能有 children")
    elif children:
        node["children"] = children
    return node


def _build_claim(raw: object, where: str, errors: list[str]) -> list[str]:
    """`claim` = 节点声明的资源（`input.pointer` / `input.key` 等），存储层只校验形状。"""
    if raw is None:
        return []
    if not isinstance(raw, list):
        errors.append(f"{where}.claim 必须是字符串数组")
        return []
    claims: list[str] = []
    for item in raw:
        if not isinstance(item, str) or not item.strip():
            errors.append(f"{where}.claim 里必须是非空字符串（收到 {item!r}）")
            continue
        claims.append(item.strip())
    return claims


def _build_params(
    kind: str | None, raw: object, where: str, errors: list[str], runnable: bool
) -> dict[str, Any]:
    """参数规范化：装饰器的已知旋钮做类型/单位/范围校验，其余键原样保留。

    草稿档（`runnable=False`）只做别名归一/去重，不校验参数是否配全/越界——编辑器
    输入到一半也会实时落盘；运行前再由完整校验拦住。
    """
    if raw is None:
        raw = {}
    if not isinstance(raw, dict):
        errors.append(f"{where}.params 必须是对象")
        return {}
    aliases = DECORATOR_PARAM_ALIASES.get(kind or "", {})
    canonical: dict[str, Any] = {}
    for key, value in raw.items():
        target = key
        for name, names in aliases.items():
            if key in names:
                target = name
                break
        if target in canonical:
            if runnable:
                errors.append(f"{where}.params 里 {target} 写了多次（含别名）")
            continue
        canonical[target] = value
    if not runnable:
        return canonical
    if kind == "retry":
        _int_param(canonical, "max_retries", where, errors, minimum=0, maximum=MAX_RETRIES)
        _int_param(canonical, "retries", where, errors, minimum=0, maximum=MAX_RETRIES)
        if "max_retries" in canonical and "retries" in canonical:
            errors.append(f"{where}.params 里 max_retries 与 retries 只能写一个")
        _int_param(canonical, "retry_interval_ms", where, errors, minimum=0, maximum=MAX_MS)
        _number_param(canonical, "cooldown", where, errors, minimum=0.0)
    elif kind == "timeout":
        _int_param(canonical, "timeout_ms", where, errors, minimum=1, maximum=MAX_MS)
        _number_param(canonical, "seconds", where, errors, minimum=0.0, exclusive_minimum=True)
        _require_one_unit(canonical, "timeout", ("timeout_ms", "seconds"), where, errors)
    elif kind == "cooldown":
        _int_param(canonical, "cooldown_ms", where, errors, minimum=0, maximum=MAX_MS)
        _number_param(canonical, "seconds", where, errors, minimum=0.0)
        _require_one_unit(canonical, "cooldown", ("cooldown_ms", "seconds"), where, errors)
    elif kind == "delay":
        # 延时可以由运行时补默认秒数；写了就必须是正数
        _number_param(canonical, "seconds", where, errors, minimum=0.0, exclusive_minimum=True)
    elif kind == "until":
        _int_param(canonical, "max_iterations", where, errors, minimum=0, maximum=10000)
    return canonical


def _require_one_unit(params: dict[str, Any], kind: str, keys: tuple[str, ...], where: str, errors: list[str]) -> None:
    present = [key for key in keys if key in params]
    if not present:
        errors.append(f"{where}.params 缺 {kind} 的时长（{' 或 '.join(keys)}）")
    elif len(present) > 1:
        errors.append(f"{where}.params 里 {' 与 '.join(present)} 只能写一个")


def _int_param(
    params: dict[str, Any],
    key: str,
    where: str,
    errors: list[str],
    *,
    minimum: int,
    maximum: int,
) -> None:
    if key not in params:
        return
    value = params[key]
    if isinstance(value, bool) or not isinstance(value, int):
        errors.append(f"{where}.params.{key} 必须是整数（收到 {value!r}）")
    elif not minimum <= value <= maximum:
        errors.append(f"{where}.params.{key} 必须在 {minimum}..{maximum}")


def _number_param(
    params: dict[str, Any],
    key: str,
    where: str,
    errors: list[str],
    *,
    minimum: float,
    exclusive_minimum: bool = False,
) -> None:
    if key not in params:
        return
    value = params[key]
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        errors.append(f"{where}.params.{key} 必须是有限数字（收到 {value!r}）")
        return
    too_small = value <= minimum if exclusive_minimum else value < minimum
    if too_small:
        comparison = ">" if exclusive_minimum else ">="
        errors.append(f"{where}.params.{key} 必须 {comparison} {minimum:g}（收到 {value!r}）")
