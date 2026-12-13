"""`FlowEngine` 的触控调度：持续触控步骤 + 并行输入。

从 `flow_engine.py` 拆出（FlowEngine 保留同名薄委托，行为与原来逐字一致）：
- 触控句柄轮询 / 手指分配 / 提交 scheduler；
- `_perform_parallel_action`：并行/调度触控通道下的动作编排（只生成事件，不直接发输入）。

输入锁、停止信号、`blocking`/游标等引擎状态仍由 FlowEngine 持有；这里只做调度。
"""

from __future__ import annotations

import contextlib
import itertools
import random
import uuid
from typing import TYPE_CHECKING, Any

from ..action_exec import ActionCancelledError, ActionDeferredError
from ..actions import Action
from ..bezier_trajectory import (
    apply_point_jitter,
    generate_swipe_track,
    generate_tap_track,
    normalize_path,
    resolve_click_human,
    resolve_swipe_bezier,
    resolve_swipe_points,
)
from ..state_machine import describe_action
from ..touch_scheduler import TouchOwner, get_touch_scheduler
from ..variables import resolve_spec

if TYPE_CHECKING:
    from .flow_engine import FlowEngine


def poll_touch(engine: FlowEngine, step_id: str) -> bool:
    handle = engine._touch_handle
    if handle is None or engine._touch_step != step_id:
        return False
    if not handle.done.is_set():
        raise ActionDeferredError("触控动作进行中")
    engine._touch_handle = None
    engine._touch_step = None
    if handle.error is not None:
        engine._touch_owner = TouchOwner(f"flow:{uuid.uuid4().hex}")
        engine._assigned_finger = None
        raise RuntimeError(str(handle.error))
    if handle.cancelled:
        engine._emit("gesture_retry", message="触控动作已取消，从头重试")
        return False
    return True


def finger_for(engine: FlowEngine, params: dict[str, Any]) -> int:
    explicit = params.get("finger")
    if explicit is not None:
        if not isinstance(explicit, int) or isinstance(explicit, bool) or not 1 <= explicit <= 10:
            raise ValueError("finger 必须是 1..10 的整数")
        engine._assigned_finger = explicit
        return explicit
    scheduler = get_touch_scheduler(engine.controller)
    assert scheduler is not None
    engine._assigned_finger = scheduler.allocate_finger(
        engine._touch_owner, engine._assigned_finger or engine._default_finger
    )
    return engine._assigned_finger


def submit_touch(
    engine: FlowEngine,
    step_id: str,
    params: dict[str, Any],
    events: list[tuple[float, str, float, float]],
    *,
    owner: TouchOwner | None = None,
) -> None:
    scheduler = get_touch_scheduler(engine.controller)
    assert scheduler is not None
    finger = int(params["finger"]) if owner is not None else finger_for(engine, params)
    owner = owner if owner is not None else engine._touch_owner
    guard = engine.input_guard() if engine.input_guard is not None else contextlib.nullcontext()
    with guard:
        if engine._stop_requested.is_set():
            raise ActionCancelledError("设备动作已取消")
        engine._touch_handle = scheduler.submit(owner, finger, events)
    engine._touch_step = step_id
    raise ActionDeferredError("触控动作进行中")


def perform_parallel_action(engine: FlowEngine, step_id: str, spec: dict[str, Any], params: dict[str, Any]) -> str:
    if poll_touch(engine, step_id):
        engine.stats["actions"] += 1
        return describe_action(spec)
    resolved = resolve_spec(dict(spec), engine.variables, engine._scores())
    action = Action.parse(resolved)
    defaults = dict(engine.graph.defaults)
    if action.type == "swipe":
        start = engine._resolve_point(action, action.target, action.x, action.y)
        end = engine._resolve_point(action, action.to_target, action.to_x, action.to_y, allow_auto=True)
        duration = max(0.05, action.duration_ms / 1000)
        config = resolve_swipe_bezier(resolved, defaults)
        path = normalize_path(action.path)
        if path is None:
            path = (
                generate_swipe_track(start, end, duration=duration, config=config)
                if config.enabled
                else resolve_swipe_points(start, end, duration, None)
            )
        lengths = [((b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2) ** 0.5 for a, b in itertools.pairwise(path)]
        total = sum(lengths)
        events = [(0.0, "down", *path[0])]
        elapsed = 0.0
        for index, point in enumerate(path[1:]):
            elapsed += duration * lengths[index] / total if total else duration / max(1, len(path) - 1)
            events.append((elapsed, "move", *point))
        events.append((duration + max(0, action.hold_ms) / 1000, "up", *path[-1]))
    else:
        points = engine._resolve_points(action, action.target, action.x, action.y)
        config_click = resolve_click_human(resolved, defaults)
        duration_ms = max(50, action.duration_ms) if action.type == "long_press" else config_click.duration_ms
        duration_ms = max(10, duration_ms)
        if config_click.delay_jitter_ms > 0:
            duration_ms = max(
                10, round(duration_ms + random.uniform(-config_click.delay_jitter_ms, config_click.delay_jitter_ms))
            )
        duration = duration_ms / 1000
        events = []
        offset = 0.0
        for point in points:
            landed = apply_point_jitter(point, config_click.jitter_px)
            for _ in range(2 if action.type == "double_click" else 1):
                path = (
                    generate_tap_track(landed, duration=duration, micro_px=config_click.micro_px)
                    if config_click.micro_px > 0
                    else [landed]
                )
                events.append((offset, "down", *path[0]))
                for index, current in enumerate(path[1:], 1):
                    events.append((offset + duration * index / max(1, len(path) - 1), "move", *current))
                events.append((offset + duration, "up", *path[-1]))
                offset += duration + max(0.03, min(0.08, duration))
            offset += 0.12
    submit_touch(engine, step_id, params, events)
    return describe_action(resolved)


def perform_touch(engine: FlowEngine, step_id: str, params: dict[str, Any]) -> None:
    if poll_touch(engine, step_id):
        return
    phase = str(params.get("phase") or "")
    scheduler = get_touch_scheduler(engine.controller)
    assert scheduler is not None
    finger = finger_for(engine, params)
    if phase == "up":
        x, y = scheduler.position(engine._touch_owner, finger)
    else:
        x, y = float(params.get("x", 0.5)), float(params.get("y", 0.5))
    duration = max(0, min(600000, float(params.get("duration_ms", 0)))) / 1000
    events = [(0.0, phase, x, y)]
    if phase == "move" and duration:
        sx, sy = scheduler.position(engine._touch_owner, finger)
        count = max(1, min(1000, int(duration / 0.01)))
        events = [
            (duration * i / count, "move", sx + (x - sx) * i / count, sy + (y - sy) * i / count)
            for i in range(1, count + 1)
        ]
    submit_touch(engine, step_id, params, events)
