"""`flow_engine` 的纯数据/结构辅助：步骤参数归一化、条件/循环块下标、变量值收窄。

从 `flow_engine.py` 拆出（FlowEngine 内部用模块级别名 import，行为不变）：
- `as_int`：`graph.default()` 取值兜底；
- `click_target_mode` / `normalize_click_params` / `coerce_norm_rect`：点击参数归一化；
- `branch_marks` / `loop_marks` / `LoopFrame`：块结构下标映射；
- `public_params` / `as_var_value`：事件 extra 与变量存储的值整形。
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from ..variables import VarValue
from .flow_model import explicit_click_target_mode


def as_int(value: object, fallback: int) -> int:
    """`graph.default()` 非整数时用 fallback。"""
    return value if isinstance(value, int) and not isinstance(value, bool) else fallback


def is_pending_link(step: dict[str, Any]) -> bool:
    params = step.get("params")
    return isinstance(params, dict) and bool(params.get("_pendingLink"))


def is_norm_rect(value: object) -> bool:
    return coerce_norm_rect(value) is not None


def coerce_norm_rect(value: object) -> list[float] | None:
    """归一化 [x,y,w,h]：兼容 list / 部分 JSON 对象写法。"""
    raw: list[object] | None = None
    if isinstance(value, (list, tuple)) and len(value) == 4:
        raw = list(value)
    elif isinstance(value, dict) and all(key in value for key in ("x", "y", "w", "h")):
        raw = [value["x"], value["y"], value["w"], value["h"]]
    if raw is None:
        return None
    try:
        x, y, w, h = (float(str(item)) for item in raw)
    except (TypeError, ValueError):
        return None
    if not (w > 0 and h > 0 and 0 <= x <= 1 and 0 <= y <= 1 and x + w <= 1.001 and y + h <= 1.001):
        return None
    return [x, y, w, h]


def normalize_click_params(params: dict[str, Any]) -> dict[str, Any]:
    coerced = coerce_norm_rect(params.get("rect"))
    if coerced is None:
        return params
    return {**params, "rect": coerced}


def click_target_mode(params: dict[str, Any]) -> str:
    """与桌面端 `clickTargetMode` 对齐：坐标 / 随机范围 / 识别器。"""
    by = explicit_click_target_mode(params)
    if by is not None:
        return by
    rec = str(params.get("rec") or "").strip()
    if is_norm_rect(params.get("rect")) and not rec:
        return "region"
    if rec:
        return "recognizer"
    return "coord"


#: 需要"等到识别命中"的步骤
CONDITION_KINDS = ("wait", "cond")

#: 块的收尾/分隔标记：是块结构的一部分，不参与"未接入"判定
BLOCK_END_KINDS = ("else", "condend", "loopend", "parallelbranch", "parallelend")

#: "做一件事"的步骤 → 引擎 Action 的类型
ACTION_KINDS = {"click": "click", "hold": "long_press", "swipe": "swipe", "key": "key", "text": "text", "app": "app"}


def branch_marks(steps: list[dict[str, Any]]) -> tuple[dict[int, tuple[int | None, int]], dict[int, int]]:
    """「条件」分叉的下标映射。

    返回 (每个「条件」→ (否则下标|None, 条件结束下标), 每个「否则」→ 对应的「条件结束」下标)。
    校验（`validate_flow`）已保证标记严格 LIFO 配对，这里对坏结构**只跳过不抛** ——
    一份手改坏的图不该把采集线程打死。
    """
    cond_else: dict[int, int] = {}
    cond_end: dict[int, int] = {}
    open_conds: list[int] = []
    for index, step in enumerate(steps):
        kind = step.get("type")
        if kind == "cond":
            open_conds.append(index)
        elif kind == "else":
            if open_conds:
                cond_else[open_conds[-1]] = index
        elif kind == "condend" and open_conds:
            cond_end[open_conds.pop()] = index
    branches = {ci: (cond_else.get(ci), cond_end.get(ci, -1)) for ci in cond_end}
    else_to_end = {e: end for (e, end) in branches.values() if e is not None}
    return branches, else_to_end


def loop_marks(steps: list[dict[str, Any]]) -> dict[int, tuple[int, int]]:
    """每个「循环」→ (循环体首步下标, 「循环结束」下标)。"""
    open_loops: list[int] = []
    out: dict[int, tuple[int, int]] = {}
    for index, step in enumerate(steps):
        kind = step.get("type")
        if kind == "loop":
            open_loops.append(index)
        elif kind == "loopend" and open_loops:
            loop_index = open_loops.pop()
            out[loop_index] = (loop_index + 1, index)
    return out


@dataclass
class LoopFrame:
    loop_index: int
    body_start: int
    remaining: int
    total: int


def as_var_value(value: object) -> VarValue:
    """把 `resolve_value` 的结果收窄成变量能存的值（表达式算出 list/dict 时就转字符串）。"""
    if isinstance(value, (bool, int, float, str)):
        return value
    return str(value)


def public_params(params: dict[str, Any]) -> dict[str, Any]:
    """去掉引擎内部参数（`_` 开头），值收成 JSON 能放下的形状（写进事件 extra）。"""
    out: dict[str, Any] = {}
    for key, value in params.items():
        if key.startswith("_"):
            continue
        if value is None or isinstance(value, (str, int, float, bool, list, dict)):
            out[key] = value
        else:
            out[key] = str(value)
    return out
