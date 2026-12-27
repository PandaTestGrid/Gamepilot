"""AI 会话域 RPC：`ai.chat`（流式）/ `ai.chat.cancel` / `ai.models`。

模型配置（Base URL / Key / 模型名）由界面随请求传入；引擎只用不存。
流式增量通过 `ai.chat.event` 通知推给界面：
`{requestId, kind: delta|done|error, content, reasoning, ...}`。
"""

from __future__ import annotations

import base64
import binascii
import logging
import threading
import time
import uuid
from typing import TYPE_CHECKING, Any

from ..core import ai_chat, ai_stt, local_stt
from ..core.redact import redact_secrets
from ..protocol import (
    METHOD_AI_CHAT,
    METHOD_AI_CHAT_CANCEL,
    METHOD_AI_MODELS,
    METHOD_AI_STT,
    METHOD_AI_STT_LOCAL_INSTALL,
    METHOD_AI_STT_LOCAL_STATUS,
    NOTIFY_AI_CHAT,
    NOTIFY_AI_STT_LOCAL_PROGRESS,
)
from .params import optional_str, require_str

if TYPE_CHECKING:  # 避免循环导入
    from .session import SessionManager
    from .stdio import RpcServer

logger = logging.getLogger("gamepilot.rpc.ai")

__all__ = ["register"]

JOBS = ai_chat.ChatJobs()
LOCAL_INSTALL_LOCK = threading.Lock()
LOCAL_INSTALLING: set[str] = set()


def _messages(value: Any) -> list[dict[str, Any]]:
    if not isinstance(value, list) or not value:
        raise ValueError("messages 不能为空")
    out: list[dict[str, Any]] = []
    for item in value:
        if not isinstance(item, dict):
            continue
        role = str(item.get("role") or "").strip()
        content = item.get("content")
        if role not in ("system", "user", "assistant", "tool"):
            continue
        if role == "tool":
            if isinstance(content, str):
                out.append(
                    {
                        "role": "tool",
                        "content": content,
                        "tool_call_id": item.get("tool_call_id") or "",
                    }
                )
            continue
        if role == "assistant" and isinstance(item.get("tool_calls"), list):
            message: dict[str, Any] = {"role": "assistant", "tool_calls": item["tool_calls"]}
            if isinstance(content, str) and content.strip():
                message["content"] = content
            out.append(message)
            continue
        if isinstance(content, str):
            if content.strip():
                out.append({"role": role, "content": content})
            continue
        if isinstance(content, list):
            out.append({"role": role, "content": content})
    if not out:
        raise ValueError("messages 里没有可用的对话内容")
    return out


def register(server: RpcServer, manager: SessionManager) -> None:
    """注册 AI 会话 RPC（不依赖设备，manager 仅保持签名一致）。"""
    _ = manager

    @server.method(METHOD_AI_MODELS)
    def _models(params: dict[str, Any]) -> dict[str, Any]:
        base_url = require_str(params, "baseUrl")
        api_key = optional_str(params, "apiKey") or ""
        return {"models": ai_chat.list_models(base_url=base_url, api_key=api_key)}

    @server.method(METHOD_AI_CHAT)
    def _chat(params: dict[str, Any]) -> dict[str, Any]:
        base_url = require_str(params, "baseUrl")
        api_key = optional_str(params, "apiKey") or ""
        model = optional_str(params, "model") or ""
        messages = _messages(params.get("messages"))
        request_id = optional_str(params, "requestId") or uuid.uuid4().hex
        temperature = params.get("temperature")
        max_tokens = params.get("maxTokens")
        tools_raw = params.get("tools")
        tools = tools_raw if isinstance(tools_raw, list) else None
        tool_choice = params.get("toolChoice")
        reasoning_effort = optional_str(params, "reasoningEffort")
        automation_mode = ai_chat.check_automation_mode(params.get("automationMode"))
        if automation_mode:
            tools = None
            tool_choice = None
        stop = JOBS.begin(request_id)
        logger.info("AI 会话开始: model=%s messages=%d tools=%d", model or "(默认)", len(messages), len(tools or []))

        def worker() -> None:
            def emit(payload: dict[str, Any]) -> None:
                server.notify(NOTIFY_AI_CHAT, {"requestId": request_id, **payload})

            try:
                result = ai_chat.stream_chat(
                    base_url=base_url,
                    api_key=api_key,
                    model=model,
                    messages=messages,
                    on_delta=lambda content, reasoning: emit(
                        {"kind": "delta", "content": content, "reasoning": reasoning}
                    ),
                    should_stop=stop.is_set,
                    temperature=float(temperature) if isinstance(temperature, (int, float)) else None,
                    max_tokens=int(max_tokens) if isinstance(max_tokens, int) else None,
                    tools=tools,
                    tool_choice=tool_choice,
                    reasoning_effort=reasoning_effort,
                    **({"automation_mode": automation_mode} if automation_mode else {}),
                )
                emit(
                    {
                        "kind": "done",
                        "content": result.get("content") or "",
                        "reasoning": result.get("reasoning") or "",
                        "finishReason": result.get("finishReason"),
                        "usage": result.get("usage"),
                        "toolCalls": result.get("toolCalls") or [],
                        "cancelled": stop.is_set(),
                    }
                )
            except Exception as exc:
                logger.warning("AI 会话失败: %s", exc)
                emit({"kind": "error", "error": str(exc)})
            finally:
                JOBS.finish(request_id)

        threading.Thread(target=worker, name="ai-chat", daemon=True).start()
        return {"requestId": request_id}

    @server.method(METHOD_AI_CHAT_CANCEL)
    def _cancel(params: dict[str, Any]) -> dict[str, Any]:
        request_id = require_str(params, "requestId")
        JOBS.cancel(request_id)
        return {"cancelled": True}

    @server.method(METHOD_AI_STT)
    def _stt(params: dict[str, Any]) -> dict[str, Any]:
        protocol = optional_str(params, "protocol") or "auto"
        model = optional_str(params, "model") or ""
        local_request = protocol == "local" or (
            protocol in ("", "auto") and local_stt.is_local_model(model)
        )
        base_url = (
            optional_str(params, "baseUrl") or ""
            if local_request
            else require_str(params, "baseUrl")
        )
        api_key = optional_str(params, "apiKey") or ""
        language = optional_str(params, "language") or ""
        encoded = require_str(params, "audioBase64")
        try:
            audio = base64.b64decode(encoded, validate=True)
        except (binascii.Error, ValueError) as exc:
            raise ValueError("audioBase64 不是合法的 base64 音频") from exc
        return ai_stt.transcribe(
            base_url=base_url,
            api_key=api_key,
            model=model,
            audio=audio,
            protocol=protocol,
            language=language,
        )

    @server.method(METHOD_AI_STT_LOCAL_STATUS)
    def _local_status(params: dict[str, Any]) -> dict[str, Any]:
        _ = params
        return {
            "models": local_stt.catalog(),
            "runtimeAvailable": local_stt.runtime_available(),
        }

    @server.method(METHOD_AI_STT_LOCAL_INSTALL)
    def _local_install(params: dict[str, Any]) -> dict[str, Any]:
        spec = local_stt.model_spec(require_str(params, "spec"))
        if local_stt.installed(spec):
            return {"started": False, "installed": True}
        with LOCAL_INSTALL_LOCK:
            if spec in LOCAL_INSTALLING:
                return {"started": False, "installing": True}
            LOCAL_INSTALLING.add(spec)

        def worker() -> None:
            state = {"pct": -1, "at": 0.0}

            def emit(state_name: str, progress: int, error: str | None = None) -> None:
                payload: dict[str, Any] = {
                    "spec": spec,
                    "state": state_name,
                    "progress": progress,
                }
                if error:
                    payload["error"] = error
                server.notify(NOTIFY_AI_STT_LOCAL_PROGRESS, payload)

            def on_progress(value: float) -> None:
                pct = max(0, min(100, int(value * 100)))
                now = time.monotonic()
                if pct == state["pct"]:
                    return
                if (
                    pct < 100
                    and state["pct"] >= 0
                    and pct - state["pct"] < 2
                    and now - state["at"] < 1.0
                ):
                    return
                state["pct"] = pct
                state["at"] = now
                emit("downloading", pct)

            emit("downloading", 0)
            try:
                local_stt.install(spec, on_progress)
                emit("loading", 100)
                local_stt.prepare(spec)
                emit("ready", 100)
            except Exception as exc:
                logger.warning("本地语音模型下载失败: spec=%s error=%s", spec, exc)
                emit(
                    "error",
                    max(0, int(state["pct"])),
                    redact_secrets(str(exc)),
                )
            finally:
                with LOCAL_INSTALL_LOCK:
                    LOCAL_INSTALLING.discard(spec)

        threading.Thread(target=worker, name=f"stt-install-{spec}", daemon=True).start()
        return {"started": True}
