"""`FlowEngine` 的状态/事件/证据输出：finished 收尾、trace 事件、步骤耗时与截图证据。

从 `flow_engine.py` 拆出（FlowEngine 保留同名薄委托，行为与原来逐字一致）。
"""

from __future__ import annotations

import contextlib
import time
from typing import TYPE_CHECKING, Any

from ..evidence import RunEvidence
from ..trace import TraceEvent
from .flow_blocks import public_params as _public_params

if TYPE_CHECKING:
    from .flow_engine import FlowEngine


def _finish(engine: FlowEngine, result: str, message: str) -> None:
    engine.cancel_actions("finish")
    engine.result = result
    engine.waiting = False
    engine.waiting_for = None
    engine.blocking = None
    if result == "failure":
        engine._capture_step(
            engine.cursor + 1,
            str(engine.current or ""),
            engine._kind_at_cursor(),
            tag="failed",
            message=message,
        )
    total_ms = None
    if engine._run_started_at is not None:
        total_ms = round((time.monotonic() - engine._run_started_at) * 1000)
    engine._emit(
        "flow_finished",
        message=message,
        extra={"result": result, "durationMs": total_ms, "steps": engine.stats["steps"]},
    )


def state(engine: FlowEngine) -> dict[str, Any]:
    return {
        "current": engine.current,
        "pending": None,
        "tick": engine.stats["ticks"],
        "stats": dict(engine.stats),
        "detections": [item.to_dict() for item in engine.detections.values()],
        "waiting": engine.waiting,
        "activeStepIds": engine.active_step_ids,
    }


def _flush(engine: FlowEngine) -> list[TraceEvent]:
    out = engine._outbox
    engine._outbox = []
    return out


def _loop_progress(engine: FlowEngine) -> list[dict[str, Any]]:
    """当前循环栈：前端循环节点头部用来画「2 / 12」。"""
    out: list[dict[str, Any]] = []
    for frame in engine._loop_stack:
        if not 0 <= frame.loop_index < len(engine.steps):
            continue
        step_id = str(engine.steps[frame.loop_index].get("id") or "")
        if not step_id:
            continue
        total = max(1, int(frame.total))
        remaining = max(0, int(frame.remaining))
        current = min(total, max(1, total - remaining + 1))
        out.append({"stepId": step_id, "current": current, "total": total})
    return out


def _kind_at_cursor(engine: FlowEngine) -> str:
    if 0 <= engine.cursor < len(engine.steps):
        return str(engine.steps[engine.cursor].get("type") or "")
    return ""


def _step_extra(engine: FlowEngine, params: dict[str, Any] | None = None) -> dict[str, Any]:
    """这一步的调试字段：第几步、类型、实际参数、耗时（毫秒）。"""
    extra: dict[str, Any] = {"index": engine.cursor + 1, "kind": engine._kind_at_cursor()}
    if params is not None:
        extra["params"] = _public_params(params)
    if engine._step_started_at is not None:
        extra["durationMs"] = round((time.monotonic() - engine._step_started_at) * 1000)
    return extra


def _emit_step_finished(engine: FlowEngine, message: str) -> TraceEvent:
    extra = engine._step_extra()
    event = engine._emit("step_finished", message=message, extra=extra)
    if engine.evidence is not None and "durationMs" in extra:
        engine.evidence.merge(engine.cursor + 1, {"durationMs": extra["durationMs"]})
    engine._step_started_at = None
    return event


def _capture_step(
    engine: FlowEngine,
    index: int,
    step_id: str,
    kind: str,
    params: dict[str, Any] | None = None,
    *,
    tag: str = "step",
    message: str = "",
) -> None:
    """把这一步的证据（截图 + 参数）记下来（没挂证据目录时什么也不做）。"""
    if engine.evidence is None:
        return
    image = engine._last_frame.image if engine._last_frame is not None else None
    engine.evidence.step(
        index,
        step_id,
        kind,
        image,
        tag=tag,
        message=message,
        params=_public_params(params) if params else None,
    )


def attach_evidence(engine: FlowEngine, evidence: RunEvidence | None) -> None:
    engine.evidence = evidence


def close_evidence(engine: FlowEngine) -> RunEvidence | None:
    """跑完收尾：返回证据目录（调用方拿去给界面看），并解除挂载。"""
    evidence = engine.evidence
    engine.evidence = None
    if evidence is not None:
        evidence.close()
    return evidence


def _emit(engine: FlowEngine, type_: str, *, message: str = "", extra: dict[str, Any] | None = None) -> TraceEvent:
    if engine._parent is not None:
        if type_ == "flow_finished":
            type_ = "branch_finished"
        payload = dict(extra or {})
        payload.setdefault("loops", engine._loop_progress())
        payload["branchPath"] = list(engine._branch_path)
        payload["stepId"] = engine.current
        root = engine._root
        current = root.current
        root.current = engine.current
        try:
            return root._emit(type_, message=message, extra=payload)
        finally:
            root.current = current
    engine.seq += 1
    payload = dict(extra or {})
    if "loops" not in payload:
        payload["loops"] = engine._loop_progress()
    event = TraceEvent(
        seq=engine.seq,
        ts=time.time(),
        type=type_,
        node=engine.current,
        edge=None,
        message=message,
        extra=payload,
    )
    engine.trace.add_event(event)
    if engine.evidence is not None:
        engine.evidence.event(event.to_dict())
    engine._outbox.append(event)
    if engine.on_event:
        with contextlib.suppress(Exception):
            engine.on_event(event)
    return event
