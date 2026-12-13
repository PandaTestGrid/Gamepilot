"""Asynchronous workflow bridge to installed local model components; no HTTP."""

from __future__ import annotations

import json
import re
import threading
import time
from dataclasses import dataclass, field
from typing import Any

from .model_components import MODEL_COMPONENTS

MAX_BYTES = 1024 * 1024
_SLOTS = threading.BoundedSemaphore(4)


def validate_params(params: dict[str, Any]) -> tuple[str, dict[str, Any], str, int]:
    if "url" in params:
        raise ValueError("旧 HTTP 推理节点已停用，请选择已安装的本地模型组件")
    component = params.get("component", "")
    output = params.get("output", "inference_result")
    if not isinstance(component, str) or not re.fullmatch(r"[a-z0-9][a-z0-9._-]{0,99}", component):
        raise ValueError("请选择本地模型组件")
    if not isinstance(output, str) or not output.strip() or len(output) > 200:
        raise ValueError("请填写结果变量名")
    timeout = params.get("timeout_ms", 10000)
    if type(timeout) is not int or not 100 <= timeout <= 60000:
        raise ValueError("推理超时必须为 100..60000 毫秒的整数")
    raw = params.get("input", "{}")
    try:
        payload = json.loads(raw) if isinstance(raw, str) else raw
    except (ValueError, RecursionError) as exc:
        raise ValueError("输入必须是有效 JSON 对象") from exc
    if not isinstance(payload, dict):
        raise ValueError("推理输入必须是 JSON 对象")
    return component, payload, output.strip(), timeout


@dataclass
class InferenceJob:
    output: str
    deadline: float
    done: threading.Event = field(default_factory=threading.Event)
    cancelled: threading.Event = field(default_factory=threading.Event)
    result: dict[str, Any] | None = None
    error: str = ""


def start_request(component: str, payload: dict[str, Any], output: str, timeout_ms: int) -> InferenceJob:
    try:
        encoded = json.dumps(payload, ensure_ascii=False, allow_nan=False).encode()
    except (ValueError, TypeError, RecursionError) as exc:
        raise ValueError("推理输入无法编码为 JSON") from exc
    if len(encoded) > MAX_BYTES:
        raise ValueError("推理输入超过 1 MiB")
    if not _SLOTS.acquire(blocking=False):
        raise ValueError("本地推理请求繁忙，请稍后重试")
    job = InferenceJob(output, time.monotonic() + timeout_ms / 1000)

    def worker() -> None:
        try:
            result = MODEL_COMPONENTS.infer(component, payload, timeout_ms, job.cancelled)
            if not job.cancelled.is_set():
                if not isinstance(result, dict) or "result" not in result:
                    raise ValueError("模型响应必须包含 result 字段")
                json.dumps(result, allow_nan=False)
                job.result = result
        except (ValueError, RuntimeError, OSError, TypeError, RecursionError) as exc:
            job.error = str(exc)
        finally:
            job.done.set()
            _SLOTS.release()

    threading.Thread(target=worker, name="local-model-inference", daemon=True).start()
    return job
