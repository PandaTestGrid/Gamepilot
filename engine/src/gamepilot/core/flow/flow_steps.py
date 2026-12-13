"""`FlowEngine` 的步骤动作执行：步骤参数 → Action spec → 发输入 → 事件/证据。

从 `flow_engine.py` 拆出（FlowEngine 保留同名薄委托，`_spec_for`/`perform`/`run_action`
等被测试直接调用的入口不变）。落点解析在 `core/action_target.py`，设备输入在
`core/action_exec.py`；这里只做「步骤语义」：参数映射、执行事务、结果事件、证据合并、
赋值步骤。等待/重试/游标推进仍由 FlowEngine 负责。
"""

from __future__ import annotations

import contextlib
import time
from typing import TYPE_CHECKING, Any

from .. import action_exec
from ..action_exec import ActionCancelledError, ActionDeferredError
from ..actions import Action
from ..app_action import perform_app_action
from ..state_machine import describe_action
from ..variables import VarValue, resolve_spec, resolve_value
from .flow_blocks import as_int as _as_int
from .flow_blocks import as_var_value as _as_var_value
from .flow_blocks import click_target_mode as _click_target_mode
from .flow_blocks import coerce_norm_rect as _coerce_norm_rect
from .flow_blocks import normalize_click_params as _normalize_click_params
from .flow_blocks import public_params as _public_params

if TYPE_CHECKING:
    from .flow_engine import FlowEngine


def spec_for(engine: FlowEngine, kind: str, params: dict[str, Any]) -> dict[str, Any]:
    """目录里的参数 → 引擎的 action spec（两边的字段名不一样，映射只在这一处）。"""
    if kind in ("click", "hold"):
        raw_event = str(params.get("event") or "").strip()
        if kind == "hold" and not raw_event:
            action_type = "long_press"
        elif raw_event == "double_click":
            action_type = "double_click"
        elif raw_event in ("long_press", "hold"):
            action_type = "long_press"
        else:
            action_type = "click"

        mode = _click_target_mode(params)
        if mode == "region":
            coerced = _coerce_norm_rect(params.get("rect"))
            if coerced is None:
                raise ValueError("随机范围点击尚未框选范围（请在画面栏拖框后再运行）")
            spec = {
                "type": action_type,
                "rect": coerced,
                "random_in_rect": True,
            }
        elif mode == "coord":
            x, y = params.get("x"), params.get("y")
            if x is None or y is None:
                raise ValueError("坐标点击缺少 x/y（请在节点填写或在画面上选点）")
            spec = {"type": action_type, "x": x, "y": y}
        else:
            rec = str(params.get("rec") or "").strip()
            if not rec:
                raise ValueError("图像点击尚未选择识别器")
            spec = {"type": action_type, "target": rec}
            strategy = str(params.get("strategy") or "auto").strip().lower()
            if strategy and strategy != "auto":
                spec["strategy"] = strategy
                if strategy == "nth":
                    spec["index"] = params.get("index", 1)
        if action_type == "long_press":
            default_long_ms = _as_int(engine.graph.default("long_press_duration_ms", 600), 600)
            spec["duration_ms"] = params.get("duration_ms") or default_long_ms
        # 拟人参数（偏移 / 按下 / 微移）只读全局设置，不从这里往下传
        return spec
    if kind == "swipe":
        default_swipe_ms = _as_int(engine.graph.default("swipe_duration_ms", 300), 300)
        spec = {
            "type": "swipe",
            "x": params.get("x"),
            "y": params.get("y"),
            "to_x": params.get("to_x"),
            "to_y": params.get("to_y"),
            "duration_ms": params.get("duration_ms") or default_swipe_ms,
        }
        # 连续轨迹 / 末端按住（ADR 0002）：给了就按轨迹走，起点终点从首尾取
        if isinstance(params.get("path"), list):
            spec["path"] = params["path"]
        if params.get("hold_ms") not in (None, ""):
            spec["hold_ms"] = params["hold_ms"]
        # 拟人贝塞尔参数只读全局设置，不从这里往下传
        return spec
    if kind == "app":
        return {"type": "app", "operation": params.get("operation"), "identifier": params.get("identifier")}
    if kind == "key":
        return {"type": "key", "value": params.get("value")}
    return {"type": "text", "value": params.get("value")}


def perform_step(engine: FlowEngine, step_id: str, kind: str, params: dict[str, Any]) -> tuple[bool, str]:
    if kind in ("click", "hold"):
        params = _normalize_click_params(params)
    spec: dict[str, Any] = {}
    try:
        spec = dict(spec_for(engine, kind, params))
        if (engine._parent is not None or engine.uses_scheduled_touches) and kind in ("click", "hold", "swipe"):
            described = engine._perform_parallel_action(step_id, spec, params)
        else:
            described = perform(engine, spec)
        if engine._stop_requested.is_set():
            raise ActionCancelledError("设备动作已取消")
    except ActionCancelledError:
        return False, "已停止"
    except ActionDeferredError:
        raise
    except Exception as error:
        engine.stats["failed"] += 1
        message = str(error) or error.__class__.__name__
        engine._emit("step_failed", message=message, extra={**engine._step_extra(params), "reason": message})
        return False, message
    details = match_details(engine, params)
    engine._emit(
        "action_executed",
        message=described,
        extra={
            "index": engine.cursor + 1,
            "kind": kind,
            "params": resolved_params(engine, spec),
            **details,
        },
    )
    if engine.evidence is not None:
        engine.evidence.merge(engine.cursor + 1, {"result": described, **details})
    return True, described


def resolved_params(engine: FlowEngine, spec: dict[str, Any]) -> dict[str, Any]:
    """动作的实际入参（变量已求值）—— 排查"点到了哪"靠它。"""
    with contextlib.suppress(Exception):
        return _public_params(dict(resolve_spec(dict(spec), engine.variables, engine._scores())))
    return _public_params(dict(spec))


def match_details(engine: FlowEngine, params: dict[str, Any]) -> dict[str, Any]:
    """按识别器定位的动作：把当帧分数与命中框带上（"为什么没点中"就看这个）。"""
    label = str(params.get("rec") or "").strip()
    detection = engine.detections.get(label) if label else None
    if detection is None:
        return {}
    details: dict[str, Any] = {
        "label": label,
        "score": round(float(detection.score), 4),
        "matchedRect": detection.rect.to_list(),
    }
    if len(detection.all_rects()) > 1:
        details["candidates"] = len(detection.all_rects())
    if engine._last_selection:
        details.update(engine._last_selection)
    return details


def perform_setvar(engine: FlowEngine, params: dict[str, Any]) -> tuple[bool, str]:
    """「赋值」：把 `value` 求值后写进运行期变量。"""
    name = str(params.get("name") or "").strip()
    if not name:
        return False, "「赋值」没写变量名"
    try:
        value = resolve_setvar_value(engine, params.get("value", ""))
    except Exception as error:
        message = str(error) or error.__class__.__name__
        engine._emit("step_failed", message=message, extra={**engine._step_extra(params), "reason": message})
        return False, message
    engine.variables.set(name, value)
    message = f"设置变量 {name} = {engine.variables.get(name)!r}"
    if engine.evidence is not None:
        engine.evidence.merge(engine.cursor + 1, {"result": message})
    return True, message


def resolve_setvar_value(engine: FlowEngine, raw: object) -> VarValue:
    """赋值右边的取值规则。

    - `{"$var":…}` / `{"$expr":…}` / `{"$score":…}`：走 `resolve_value`；
    - 纯数字字符串：转成数字（`次数` 是数字变量时才能累加）；
    - `$` 开头：当表达式（`$次数 + 1`）；
    - 其余：原样当字面量（空串就是空串）。
    """
    if isinstance(raw, (dict, list)):
        return _as_var_value(resolve_value(raw, engine.variables, engine._scores()))
    if isinstance(raw, bool):
        return raw
    if isinstance(raw, (int, float)):
        return float(raw)
    text = str(raw).strip()
    if not text:
        return ""
    if text.startswith("$"):
        return _as_var_value(resolve_value({"$expr": text[1:].strip()}, engine.variables, engine._scores()))
    try:
        return float(text)
    except ValueError:
        return text


def perform(engine: FlowEngine, spec: dict[str, Any]) -> str:
    """在输入事务内执行；手动通道占用时可延后至下帧，不持锁做感知。"""
    if engine._stop_requested.is_set():
        raise ActionCancelledError("设备动作已取消")
    guard = engine.input_guard() if engine.input_guard is not None else contextlib.nullcontext()
    with guard:
        # 抢输入锁期间可能已收到停止；不能等到 controller 调用返回才发现。
        if engine._stop_requested.is_set():
            raise ActionCancelledError("设备动作已取消")
        return perform_guarded(engine, spec)


def perform_guarded(engine: FlowEngine, spec: dict[str, Any]) -> str:
    """执行一个动作 spec（**已求值**）。和状态机共用同一套落点解析与输入方式。"""
    if engine._stop_requested.is_set():
        raise ActionCancelledError("设备动作已取消")
    resolved = resolve_spec(dict(spec), engine.variables, engine._scores())
    described = describe_action(resolved)
    action = Action.parse(resolved)
    controller = engine.controller
    engine._last_selection = {}

    if action.type == "app":
        perform_app_action(controller, action.operation, action.identifier, cancel_event=engine._stop_requested)
        engine.stats["actions"] += 1
        return described
    if action.type == "text":
        if not hasattr(controller, "text"):
            raise ValueError("这个设备不支持「输入文字」")
        controller.text(action.value)
        engine.stats["actions"] += 1
        return described
    if action.type == "key":
        engine._press(action.value)
        engine.stats["actions"] += 1
        return described
    if action.type == "wait":
        # 这一套的"等"是**独立的一步**，不在动作里 —— 走到这里说明有人手写了 wait 动作
        raise ValueError("步骤链里不要用 wait 动作；用「延时」或「等待界面」那两步")

    if action.type == "swipe":
        start = engine._resolve_point(action, action.target, action.x, action.y)
        end = engine._resolve_point(action, action.to_target, action.to_x, action.to_y, allow_auto=True)
        action_exec.perform_swipe(
            controller,
            start,
            end,
            action,
            resolved,
            dict(engine.graph.defaults),
            cancel_event=engine._stop_requested,
        )
        engine.stats["actions"] += 1
        return described

    points = engine._resolve_points(action, action.target, action.x, action.y)
    defaults = dict(engine.graph.defaults)
    performed = action_exec.perform_taps(
        controller,
        points,
        action,
        resolved,
        defaults,
        cancel_event=engine._stop_requested,
        # 等待可被停止信号唤醒；停止后不能再遍历并点击剩余候选。
        between_points=engine._stop_requested.wait,
    )

    engine.stats["actions"] += performed
    if len(points) > 1:
        return f"{described}（共 {len(points)} 个候选，依次点击）"
    return described


def run_action(engine: FlowEngine, action: dict[str, Any]) -> str:
    """调试用："单独执行这一步" —— 不影响游标。"""
    if action.get("type") == "touch":
        raise ValueError("持续触控只能在完整流程运行，请使用运行和停止控制")
    described = perform(engine, dict(action))
    engine._emit("action_manual", message=f"单独执行：{described}")
    return described


def on_error_settings(params: dict[str, Any]) -> dict[str, Any]:
    settings = params.get("settings")
    if not isinstance(settings, dict):
        return {}
    on_error = settings.get("onError")
    return dict(on_error) if isinstance(on_error, dict) else {}


def step_index(engine: FlowEngine, step_id: str) -> int:
    for index, item in enumerate(engine.steps):
        if str(item.get("id")) == step_id:
            return index
    return -1


def note_retry_wait(engine: FlowEngine) -> None:
    """重试前等多久：`retry_interval_ms`（0 = 下一拍立刻重试）。"""
    interval = max(0, _as_int(engine.graph.default("retry_interval_ms", 0), 0))
    engine._retry_ready_at = time.monotonic() + interval / 1000 if interval else 0.0


def resolve_step_failure(engine: FlowEngine, step_id: str, params: dict[str, Any], message: str) -> str:
    """出错策略：fail | retry | continue | fallback（跳转到指定步）。"""
    policy = on_error_settings(params)
    if not policy.get("enabled"):
        global_policy = str(engine.graph.default("on_step_error", "stop") or "stop")
        if global_policy == "continue":
            engine._emit("step_error_continue", message=message)
            return "continue"
        if global_policy == "retry":
            max_retries = max(1, _as_int(engine.graph.default("step_retries", 2), 2))
            left = engine._error_retries.get(step_id, max_retries)
            if left > 0:
                engine._error_retries[step_id] = left - 1
                engine._emit(
                    "step_retry",
                    message=f"出错重试（还剩 {left} 次）: {message}",
                    extra={**engine._step_extra(params), "retry": left, "reason": message},
                )
                note_retry_wait(engine)
                return "retry"
            engine._error_retries.pop(step_id, None)
        return "fail"
    if policy.get("retry"):
        max_retries = _as_int(policy.get("retryTimes"), 3)
        if max_retries < 1:
            max_retries = 1
        left = engine._error_retries.get(step_id, max_retries)
        if left > 0:
            engine._error_retries[step_id] = left - 1
            engine._emit(
                "step_retry",
                message=f"出错重试（还剩 {left} 次）: {message}",
                extra={**engine._step_extra(params), "retry": left, "reason": message},
            )
            note_retry_wait(engine)
            return "retry"
        engine._error_retries.pop(step_id, None)
    mode = str(policy.get("mode") or "throw")
    if mode == "continue":
        engine._emit("step_error_continue", message=message)
        return "continue"
    if mode == "insertData":
        insert = policy.get("insertData")
        if isinstance(insert, dict):
            key = insert.get("key")
            if isinstance(key, str) and key.strip():
                engine.variables.set(key.strip(), insert.get("value", ""))
                engine._emit("step_error_insert", message=f"出错写入变量「{key.strip()}」")
        return "continue"
    if mode == "fallback":
        target = policy.get("fallbackStepId")
        if isinstance(target, str) and target.strip():
            index = step_index(engine, target.strip())
            if index >= 0:
                engine._emit("step_error_fallback", message=f"出错回退到第 {index + 1} 步: {message}")
                engine.cursor = index
                return "fallback"
    return "fail"


def handle_failure(engine: FlowEngine, step_id: str, params: dict[str, Any], message: str) -> str:
    """按出错策略处理失败的一步；返回 "fail" 表示整条链要停，其余可继续推进。"""
    outcome = resolve_step_failure(engine, step_id, params, message)
    if outcome == "retry":
        return "retry"
    if outcome == "continue":
        engine.stats["steps"] += 1
        engine._emit_step_finished(f"第 {engine.cursor + 1} 步完成（出错已跳过）")
        engine._announced = None
        engine.cursor += 1
        return "continue"
    if outcome == "fallback":
        engine._announced = None
        return "fallback"
    engine._finish("failure", message)
    return "fail"
