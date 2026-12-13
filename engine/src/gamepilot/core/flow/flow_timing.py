"""`FlowEngine` 的定时/等待状态机：等待识别、动作匹配超时、前置/后置延时。

从 `flow_engine.py` 拆出（FlowEngine 保留同名薄委托，行为与原来逐字一致）。
`.blocking` 计时状态仍由 FlowEngine 持有（`_blocking_for` 不搬），这里只推进它：
- `try_wait`：等待界面（稳定帧/超时）；
- `try_wait_action_target`：按识别器定位的动作在命中前跨帧等待；
- `resolve_*`：从步骤参数/全局设置解析超时与延时。

`_try_delay`（随机延时采样）留在 FlowEngine：测试直接 patch
`gamepilot.core.flow.flow_engine.random`，保持锚点在原模块。
"""

from __future__ import annotations

import time
from typing import TYPE_CHECKING, Any

from ..frame import Frame
from .flow_blocks import as_int as _as_int
from .flow_blocks import click_target_mode as _click_target_mode

if TYPE_CHECKING:
    from .flow_engine import FlowEngine


def try_wait(engine: FlowEngine, step_id: str, params: dict[str, Any], frame: Frame) -> str:
    label = str(params.get("rec") or "")
    if not label:
        engine.blocking = None
        return engine._handle_failure(step_id, params, "「等待界面」还没选要等哪个识别器")
    default_wait_ms = _as_int(engine.graph.default("wait_timeout_ms", 20000), 20000)
    timeout_ms = int(params.get("timeout_ms") or default_wait_ms)
    default_vote = _as_int(engine.graph.default("vote", 2), 2)
    stable_frames = max(1, int(params.get("stable_frames") or default_vote))
    state = engine._blocking_for(step_id, frame.index)

    if (time.monotonic() - state.started_at) * 1000 >= timeout_ms:
        # 等待失败也必须遵守全局/步骤出错策略；重试时重新计时，不能沿用已超时的状态。
        engine.blocking = None
        return engine._handle_failure(
            step_id, params, f"等待「{label}」超时（{timeout_ms}ms）· {engine._best_score_text(label)}"
        )
    if frame.index <= state.entered_frame:
        return "wait"  # 还是进入时那一帧：不算数，等下一帧
    state.stable = state.stable + 1 if engine._hit(label) else 0
    if state.stable >= stable_frames:
        engine.blocking = None
        engine._error_retries.pop(step_id, None)
        return "ok"
    return "wait"


def general_settings(params: dict[str, Any]) -> dict[str, Any]:
    settings = params.get("settings")
    if not isinstance(settings, dict):
        return {}
    general = settings.get("general")
    return dict(general) if isinstance(general, dict) else {}


def resolve_match_timeout_ms(engine: FlowEngine, params: dict[str, Any], *, default_fallback: int = 20000) -> int:
    # 条件/动作可以直接写 timeout_ms（条件面板使用这个字段）；
    # 显式写 0 也要能关闭等待，不能被 `or` 当成未配置而回退到全局值。
    for key in ("timeout_ms", "match_timeout_ms"):
        direct = params.get(key)
        if isinstance(direct, (int, float)) and not isinstance(direct, bool):
            return max(0, int(direct))
    general = general_settings(params)
    override = general.get("matchTimeoutMs")
    if isinstance(override, (int, float)) and not isinstance(override, bool):
        return max(0, int(override))
    return max(0, _as_int(engine.graph.default("match_timeout_ms", default_fallback), default_fallback))


def resolve_pre_delay_ms(engine: FlowEngine, params: dict[str, Any]) -> int:
    general = general_settings(params)
    override = general.get("preDelayMs")
    if isinstance(override, (int, float)) and not isinstance(override, bool):
        base = max(0, int(override))
    else:
        base = max(0, _as_int(engine.graph.default("pre_action_delay_ms", 0), 0))
    return engine._with_jitter_ms(base)


def resolve_post_and_interval_ms(engine: FlowEngine, params: dict[str, Any]) -> int:
    general = general_settings(params)
    override = general.get("postDelayMs")
    if isinstance(override, (int, float)) and not isinstance(override, bool):
        post_ms = max(0, int(override))
    else:
        post_ms = max(0, _as_int(engine.graph.default("post_action_delay_ms", 0), 0))
    interval_ms = max(0, _as_int(engine.graph.default("step_interval_ms", 0), 0))
    return engine._with_jitter_ms(post_ms + interval_ms)


def try_wait_action_target(engine: FlowEngine, step_id: str, kind: str, params: dict[str, Any], frame: Frame) -> str:
    """若动作按识别器定位且当前未命中，按 match_timeout_ms（默认 20s）跨帧等待。"""
    if kind not in ("click", "hold"):
        return "ready"
    mode = _click_target_mode(params)
    if mode in ("coord", "region"):
        return "ready"
    target = str(params.get("rec") or "").strip()
    if not target:
        return "ready"
    if target in engine.detections:
        if engine.blocking is not None and engine.blocking.step_id == f"{step_id}:match":
            engine.blocking = None
        return "ready"
    timeout_ms = resolve_match_timeout_ms(engine, params, default_fallback=20000)
    if timeout_ms <= 0:
        return "ready"
    state = engine._blocking_for(f"{step_id}:match", frame.index)
    if (time.monotonic() - state.started_at) * 1000 >= timeout_ms:
        engine.blocking = None
        return "timeout"
    return "wait"


def fail_action_match_timeout(engine: FlowEngine, step_id: str, params: dict[str, Any]) -> str:
    label = str(params.get("rec") or "").strip()
    timeout_ms = resolve_match_timeout_ms(engine, params, default_fallback=20000)
    return engine._handle_failure(
        step_id,
        params,
        f"等待「{label}」超时（{timeout_ms}ms）：目标当前没有命中 · {engine._best_score_text(label)}",
    )
