"""AI 会话域 RPC：`ai.chat`（流式）/ `ai.chat.cancel` / `ai.models`。

模型配置（Base URL / Key / 模型名）由界面随请求传入；引擎只用不存。
流式增量通过 `ai.chat.event` 通知推给界面：
`{requestId, kind: delta|done|error, content, reasoning, ...}`。
"""

from __future__ import annotations

import logging
import threading
import uuid
from typing import TYPE_CHECKING, Any

from ..core import ai_chat
from ..protocol import (
    METHOD_AI_CHAT,
    METHOD_AI_CHAT_CANCEL,
    METHOD_AI_MODELS,
    NOTIFY_AI_CHAT,
)
from .params import optional_str, require_str

if TYPE_CHECKING:  # 避免循环导入
    from .session import SessionManager
    from .stdio import RpcServer

logger = logging.getLogger("gamepilot.rpc.ai")

__all__ = ["register"]

JOBS = ai_chat.ChatJobs()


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

