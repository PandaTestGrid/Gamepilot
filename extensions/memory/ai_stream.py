"""OpenAI-compatible streaming completion transport for the memory extension AI."""

from __future__ import annotations

import json
import urllib.error
import urllib.request
from typing import Any, Callable


class StreamCancelled(Exception):
    """Raised when the user stops an in-flight AI request."""


def _text(value: Any) -> str:
    if isinstance(value, str):
        return value
    if isinstance(value, list):
        parts: list[str] = []
        for item in value:
            if isinstance(item, str):
                parts.append(item)
            elif isinstance(item, dict):
                text = item.get("text")
                if isinstance(text, str):
                    parts.append(text)
        return "".join(parts)
    return ""


def _normalize_tool_calls(raw: Any) -> list[dict[str, Any]]:
    calls: list[dict[str, Any]] = []
    if not isinstance(raw, list):
        return calls
    for index, item in enumerate(raw):
        if not isinstance(item, dict):
            continue
        function = item.get("function")
        if not isinstance(function, dict):
            continue
        name = str(function.get("name") or "")
        if not name:
            continue
        arguments = function.get("arguments")
        if isinstance(arguments, dict):
            arguments = json.dumps(arguments, ensure_ascii=False)
        if not isinstance(arguments, str) or not arguments.strip():
            arguments = "{}"
        calls.append(
            {
                "id": str(item.get("id") or f"call-{index}"),
                "type": "function",
                "function": {"name": name, "arguments": arguments},
            }
        )
    return calls


def stream_completion(
    url: str,
    api_key: str,
    payload: dict[str, Any],
    *,
    cancel: Any = None,
    on_content: Callable[[str], None] | None = None,
    on_reasoning: Callable[[str], None] | None = None,
) -> dict[str, Any]:
    if cancel is not None and cancel.is_set():
        raise StreamCancelled()
    headers = {
        "Content-Type": "application/json",
        "Accept": "text/event-stream, application/json",
    }
    if api_key.strip():
        headers["Authorization"] = f"Bearer {api_key.strip()}"
    request = urllib.request.Request(
        url,
        data=json.dumps({**payload, "stream": True}, ensure_ascii=False).encode("utf-8"),
        headers=headers,
        method="POST",
    )
    try:
        response = urllib.request.urlopen(request, timeout=180.0)
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode("utf-8", errors="replace")[:500].strip()
        raise RuntimeError(f"AI 服务返回 {exc.code}：{detail or exc.reason}") from exc
    except urllib.error.URLError as exc:
        raise RuntimeError(f"连不上 AI 服务：{exc.reason}") from exc

    with response:
        content_type = str(response.headers.get("Content-Type") or "").lower()
        if "text/event-stream" not in content_type:
            body = response.read().decode("utf-8", errors="replace")
            try:
                value = json.loads(body)
            except ValueError as exc:
                raise RuntimeError("AI 服务返回了无法解析的内容") from exc
            if not isinstance(value, dict):
                raise RuntimeError("AI 服务返回格式错误")
            choices = value.get("choices")
            if not isinstance(choices, list) or not choices:
                raise RuntimeError("AI 服务没有返回 choices")
            message = choices[0].get("message") if isinstance(choices[0], dict) else None
            if not isinstance(message, dict):
                raise RuntimeError("AI 服务返回的 message 格式错误")
            content = _text(message.get("content"))
            reasoning = _text(message.get("reasoning_content") or message.get("reasoning"))
            if content and on_content is not None:
                on_content(content)
            if reasoning and on_reasoning is not None:
                on_reasoning(reasoning)
            return {
                "content": content,
                "reasoning": reasoning,
                "tool_calls": _normalize_tool_calls(message.get("tool_calls")),
            }

        content_parts: list[str] = []
        reasoning_parts: list[str] = []
        calls: dict[int, dict[str, str]] = {}
        for raw_line in response:
            if cancel is not None and cancel.is_set():
                raise StreamCancelled()
            line = raw_line.decode("utf-8", errors="replace").strip()
            if not line or line.startswith(":"):
                continue
            data = line[5:].strip() if line.startswith("data:") else line
            if data == "[DONE]":
                break
            try:
                chunk = json.loads(data)
            except ValueError:
                continue
            if not isinstance(chunk, dict):
                continue
            if isinstance(chunk.get("error"), dict):
                error = chunk["error"]
                raise RuntimeError(f"AI 服务错误：{error.get('message') or '未知错误'}")
            choices = chunk.get("choices")
            if not isinstance(choices, list) or not choices:
                continue
            choice = choices[0] if isinstance(choices[0], dict) else None
            if not isinstance(choice, dict):
                continue
            delta = choice.get("delta") if isinstance(choice.get("delta"), dict) else choice.get("message")
            if not isinstance(delta, dict):
                continue
            content_delta = _text(delta.get("content"))
            if content_delta:
                content_parts.append(content_delta)
                if on_content is not None:
                    on_content(content_delta)
            reasoning_delta = _text(delta.get("reasoning_content") or delta.get("reasoning"))
            if reasoning_delta:
                reasoning_parts.append(reasoning_delta)
                if on_reasoning is not None:
                    on_reasoning(reasoning_delta)
            tool_calls = delta.get("tool_calls")
            if isinstance(tool_calls, list):
                for position, item in enumerate(tool_calls):
                    if not isinstance(item, dict):
                        continue
                    index = item.get("index")
                    if not isinstance(index, int):
                        index = position
                    slot = calls.setdefault(index, {"id": "", "name": "", "arguments": ""})
                    ident = item.get("id")
                    if isinstance(ident, str) and ident:
                        slot["id"] = ident
                    function = item.get("function")
                    if isinstance(function, dict):
                        name = function.get("name")
                        if isinstance(name, str) and name and not slot["name"]:
                            slot["name"] = name
                        arguments = function.get("arguments")
                        if isinstance(arguments, str):
                            slot["arguments"] += arguments
                        elif isinstance(arguments, dict):
                            slot["arguments"] += json.dumps(arguments, ensure_ascii=False)

        tool_calls_out: list[dict[str, Any]] = []
        for index in sorted(calls):
            slot = calls[index]
            if not slot["name"]:
                continue
            tool_calls_out.append(
                {
                    "id": slot["id"] or f"call-{index}",
                    "type": "function",
                    "function": {
                        "name": slot["name"],
                        "arguments": slot["arguments"] or "{}",
                    },
                }
            )
        return {
            "content": "".join(content_parts),
            "reasoning": "".join(reasoning_parts),
            "tool_calls": tool_calls_out,
        }
