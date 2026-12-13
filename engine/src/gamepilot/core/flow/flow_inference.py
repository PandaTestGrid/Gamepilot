"""Nonblocking installed-model workflow step and cancellation lifecycle."""

from __future__ import annotations

import json
import time
from typing import TYPE_CHECKING, Any

from ..local_inference import start_request, validate_params
from ..variables import resolve_value

if TYPE_CHECKING:
    from .flow_engine import FlowEngine


def cancel(engine: FlowEngine) -> None:
    pending = engine._inference_job
    if pending is not None:
        pending[1].cancelled.set()
        engine._inference_job = None


def advance(engine: FlowEngine, step_id: str, params: dict[str, Any]) -> tuple[str, str]:
    try:
        if engine._inference_job is None:
            component, payload, output, timeout = validate_params(params)
            spec = engine.variables.defaults.get(output)
            if spec is not None and spec.type == "number":
                raise ValueError("推理结果变量必须是文本类型")
            resolved = resolve_value(payload, engine.variables, engine._scores())
            if not isinstance(resolved, dict):
                raise ValueError("推理输入必须是 JSON 对象")
            job = start_request(component, resolved, output, timeout)
            engine._inference_job = (step_id, job)
            return "wait", ""
        owner, job = engine._inference_job
        if owner != step_id:
            cancel(engine)
            raise ValueError("推理步骤已切换，请重新运行")
        if time.monotonic() >= job.deadline:
            cancel(engine)
            raise ValueError("本地模型推理超时")
        if not job.done.is_set():
            return "wait", ""
        engine._inference_job = None
        if job.cancelled.is_set() or engine._stop_requested.is_set():
            return "wait", ""
        if job.error:
            raise ValueError(job.error)
        engine.variables.set(job.output, json.dumps(job.result, ensure_ascii=False, allow_nan=False))
        message = f"推理结果已写入 {job.output}"
        engine._emit("action_executed", message=message, extra={"kind": "inference", "output": job.output})
        if engine.evidence is not None:
            engine.evidence.merge(engine.cursor + 1, {"result": message})
        return "ok", message
    except (ValueError, TypeError, RecursionError) as exc:
        cancel(engine)
        return "fail", str(exc)
