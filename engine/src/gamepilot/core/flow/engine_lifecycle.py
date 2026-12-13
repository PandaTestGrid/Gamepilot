"""`FlowEngine` 的生命周期：启动/暂停/继续/单步/停止与子流程挂起恢复。

从 `flow_engine.py` 拆出（FlowEngine 保留同名薄委托，行为与原来逐字一致）。
"""

from __future__ import annotations

import contextlib
import time
import uuid
from typing import TYPE_CHECKING

from ..touch_scheduler import TouchOwner, get_touch_scheduler
from . import flow_inference
from .flow_blocks import branch_marks as _branch_marks
from .flow_blocks import is_pending_link as _is_pending_link
from .flow_blocks import loop_marks as _loop_marks

if TYPE_CHECKING:
    from .flow_engine import FlowEngine


def cancel_actions(engine: FlowEngine, reason: str = "external") -> None:
    flow_inference.cancel(engine)
    engine._owner_cancelled = True
    owners = [engine._touch_owner]
    for owner in owners:
        owner.cancelled.set()
    scheduler = get_touch_scheduler(engine.controller, create=False)
    handle = engine._touch_handle
    if handle is not None and not handle.done.is_set():
        engine._emit("gesture_retry", message="触控动作已取消，继续后从头重试", extra={"reason": reason})
    elif scheduler is not None and any(scheduler.has_contacts(owner) for owner in owners):
        engine._cancelled_contact = True
    engine._owner_cancelled = True
    if scheduler is not None:
        for owner in owners:
            with contextlib.suppress(Exception):
                scheduler.cancel_owner(owner)
    engine._assigned_finger = None
    if engine._touch_handle is not None:
        engine._touch_handle = None
        engine._touch_step = None
        engine._announced = None
    for child in tuple(engine._parallel_children):
        child.cancel_actions(reason)


def pause_execution(engine: FlowEngine) -> None:
    engine.paused_at = engine.current
    engine.cancel_actions("pause")
    for child in tuple(engine._parallel_children):
        child.pause_execution()


def resume(engine: FlowEngine) -> None:
    """继续：清掉暂停标记，下一拍从**当前这一步**接着来。"""
    engine.paused_at = None
    if engine._cancelled_contact:
        engine._finish("failure", "持续触点已取消，请从流程起点或所属并行块头重新运行")
        return
    if engine._owner_cancelled:
        engine._touch_owner = TouchOwner(f"flow:{uuid.uuid4().hex}")
        engine._owner_cancelled = False
    for child in tuple(engine._parallel_children):
        child.resume()
    # 被恢复的那一步自身再进入一次不算"新的一步"
    engine._skip_entry = engine._entries + 1
    engine._pause_next = False


def step(engine: FlowEngine) -> None:
    """单步：先继续，等**执行完当前这一步**、进入下一步之前再停。"""
    engine.resume()
    engine._pause_next = True


def start(engine: FlowEngine, from_step_id: str | None = None) -> None:
    """从头（或指定步骤）开始跑：再点一次「运行」就是**重跑一遍**（游标、断点经过记录都复位）。"""
    engine.cancel_actions("restart")
    engine._touch_owner = TouchOwner(f"flow:{uuid.uuid4().hex}")
    engine._owner_cancelled = False
    engine._cancelled_contact = False
    engine._parallel_children = []
    raw_steps = list((engine.graph.flow or {}).get("steps") or [])
    engine.steps = [
        step
        for step in raw_steps
        if not (
            step.get("type") == "loopbreak"
            and isinstance(step.get("params"), dict)
            and step.get("params", {}).get("_implicit")
        )
    ]
    engine._cond_branches, engine._else_to_end = _branch_marks(engine.steps)
    engine._else_owner = {
        else_index: cond_index
        for cond_index, (else_index, _end) in engine._cond_branches.items()
        if else_index is not None
    }
    engine._end_owner = {
        end_index: cond_index for cond_index, (_else, end_index) in engine._cond_branches.items() if end_index >= 0
    }
    engine._loop_marks = _loop_marks(engine.steps)
    engine.cursor = 0
    if from_step_id:
        depth = 0
        for step in engine.steps:
            if str(step.get("id")) == from_step_id and (depth or step.get("type") in ("parallelbranch", "parallelend")):
                raise ValueError("不能从并行分支内部启动，请从并行块头运行")
            if step.get("type") == "parallel":
                depth += 1
            elif step.get("type") == "parallelend":
                depth = max(0, depth - 1)
        for index, step in enumerate(engine.steps):
            if str(step.get("id")) == from_step_id:
                engine.cursor = index
                break
        else:
            raise ValueError(f"找不到步骤: {from_step_id}")
    engine._start_cursor = engine.cursor
    engine.blocking = None
    engine._breakpoint_passed = set()
    engine._entries = 0
    engine._skip_entry = -1
    engine._pause_next = False
    engine._retry_ready_at = 0.0
    engine._announced = None
    engine._error_retries = {}
    engine._loop_stack = []
    start_step = engine.steps[engine.cursor] if 0 <= engine.cursor < len(engine.steps) else None
    engine._detached_start = bool(from_step_id and start_step is not None and _is_pending_link(start_step))
    engine._hydrate_loop_stack(engine.cursor)
    engine._break_after = {}
    engine.paused_at = None
    engine.waiting = False
    engine.waiting_for = None
    engine.current = engine.steps[engine.cursor]["id"] if engine.steps else None
    engine._stop_requested.clear()
    engine.result = "running"
    engine._run_started_at = time.monotonic()
    tail = f"从第 {engine.cursor + 1} 步" if from_step_id else f"{len(engine.steps)} 步"
    engine._emit("flow_started", message=f"开始执行步骤链（{tail}）")


def wait_for_subflow(engine: FlowEngine, child_root: str = "") -> None:
    """调用子工作流成功后挂起当前链。

    游标先推进到「调用」的下一条：恢复时从下一条继续，不能再执行一次调用，
    否则会无限重复调用同一个子工作流。`result` 保持 running，界面仍显示这条链在运行
    （只是停在调用节点等子链）。真正的结束由 `resume_from_subflow` /
    `fail_from_subflow` 决定。
    """
    if engine.result != "running":
        return
    engine.cursor = min(len(engine.steps), engine.cursor + 1)
    engine.waiting = True
    engine.waiting_for = child_root or None
    name = (engine.steps[engine.cursor - 1].get("params") or {}).get("name") if engine.cursor > 0 else ""
    engine._emit("subflow_waiting", message=f"等待子工作流「{name or child_root}」执行完")


def resume_from_subflow(engine: FlowEngine) -> None:
    """子链成功后继续当前链（从调用步的下一条开始）。"""
    if engine.result != "running":
        return
    engine.waiting = False
    engine.waiting_for = None
    engine._emit("subflow_resumed", message="子工作流执行完，继续当前链")


def fail_from_subflow(engine: FlowEngine, message: str) -> None:
    """子链失败/被停止：当前链跟着失败，不能假装成功继续。"""
    engine.waiting = False
    engine.waiting_for = None
    engine._finish("failure", message)


def request_stop(engine: FlowEngine) -> None:
    """置位并同步释放本运行触点；不等待执行锁或新的采集帧。"""
    engine._stop_requested.set()
    engine.cancel_actions("stop")
    for child in tuple(engine._parallel_children):
        child.request_stop()


def stop_execution(engine: FlowEngine) -> None:
    engine.request_stop()
    if engine.result == "running":
        engine._finish("cancelled", "已停止")
