"""OpenAI 兼容的 AI 会话（流式），供界面右侧 AI 会话使用。

设计要点：
- **不保存 Key**：模型配置由界面存在本地，请求时随 RPC 传进来；
- 只依赖标准 OpenAI 协议（`/chat/completions` + SSE），所以任何兼容服务
  （OpenAI / DeepSeek / Ollama / vLLM / one-api 等）都能用，模型名不设白名单；
- 流式增量通过回调交给 RPC 层发通知；支持取消。
"""

from __future__ import annotations

import json
import threading
from collections.abc import Callable
from typing import Any
from urllib.parse import urlsplit

import requests

from .redact import redact_secrets

DEFAULT_TIMEOUT = (10.0, 180.0)  # (连接, 读取)
_CHAT_PATH = "/chat/completions"
_MODELS_PATH = "/models"
_REASONING_EFFORTS = {'low', 'medium', 'high', 'xhigh'}


def _base(value: str) -> str:
    text = (value or "").strip().rstrip("/")
    if not text:
        raise RuntimeError("没有填写 Base URL")
    if text.endswith(_CHAT_PATH) or text.endswith(_MODELS_PATH):
        return text.rsplit("/", 1)[0]
    return text


def chat_url(base_url: str) -> str:
    text = (base_url or '').strip().rstrip('/')
    if text.endswith(_CHAT_PATH):
        return text
    return f"{_base(text)}{_CHAT_PATH}"


def models_url(base_url: str) -> str:
    base = _base(base_url)
    if base.endswith(_MODELS_PATH):
        return base
    if base.endswith('/v1'):
        return f"{base}{_MODELS_PATH}"
    return f"{base}/v1{_MODELS_PATH}"


def _headers(api_key: str) -> dict[str, str]:
    headers = {"Content-Type": "application/json", "Accept": "text/event-stream"}
    key = (api_key or "").strip()
    if key:
        headers["Authorization"] = f"Bearer {key}"
    return headers


def _apply_reasoning(
    payload: dict[str, Any],
    *,
    effort: str | None,
    base_url: str,
    model: str,
) -> None:
    """把界面的推理等级转成 OpenAI 兼容请求字段。

    - 空 / `auto`：什么都不发，跟随服务端默认；
    - `off`：关闭思考。官方 DeepSeek 端点用 `thinking.type=disabled`；
      其余 OpenAI 兼容网关用 `reasoning_effort=none`（实测转发
      DeepSeek 的网关多数只认这个）；
    - 其他等级：发 `reasoning_effort`（DeepSeek 的 xhigh 会映射到 high）。
    """
    value = (effort or '').strip().lower()
    if not value or value == 'auto':
        return
    if value == 'off':
        if 'deepseek.com' in (base_url or '').lower():
            payload['thinking'] = {'type': 'disabled'}
        else:
            payload['reasoning_effort'] = 'none'
        return
    if value in _REASONING_EFFORTS:
        payload['reasoning_effort'] = value



def _parse_delta(payload: dict[str, Any]) -> tuple[str, str]:
    choice = (payload.get("choices") or [{}])[0] or {}
    delta = choice.get("delta") or choice.get("message") or {}
    content = delta.get("content") or ""
    reasoning = delta.get("reasoning_content") or delta.get("reasoning") or ""
    if not isinstance(content, str):
        content = ""
    if not isinstance(reasoning, str):
        reasoning = ""
    return content, reasoning


_AUTOMATION_LIMITS = {"fast": 768, "reflect": 6144, "rescue": 512, "prefill": 1}


def check_automation_mode(value: object) -> str | None:
    if value is None:
        return None
    if not isinstance(value, str) or value not in _AUTOMATION_LIMITS:
        raise ValueError("automationMode 必须为 fast、reflect、rescue 或 prefill")
    return value


def _automation_options(payload: dict[str, Any], base_url: str, mode: str) -> None:
    # The engine owns the wire contract. Never inherit tool selection or thinking from an Agent turn.
    payload["max_tokens"] = _AUTOMATION_LIMITS[mode]
    payload["stream"] = mode == "fast"
    if mode == "fast":
        payload["stream_options"] = {"include_usage": True}
    elif mode in ("reflect", "rescue"):
        payload["response_format"] = {"type": "json_object"}
    deepseek = urlsplit(base_url).hostname == "api.deepseek.com"
    if deepseek:
        payload["thinking"] = {"type": "enabled" if mode == "reflect" else "disabled"}
    if mode == "reflect" or not deepseek:
        payload["reasoning_effort"] = "low" if mode == "reflect" else "none"


def _automation_result(content: str, finish: str | None, usage: Any = None) -> dict[str, Any]:
    return {"content": content, "finishReason": finish, "usage": usage, "reasoning": "", "toolCalls": []}


def _automation_response(
    response: requests.Response,
    mode: str,
    on_delta: Callable[[str, str], None],
    stopped: Callable[[], bool],
) -> dict[str, Any]:
    # Only model-visible answer text is actionable. Never relay thought traces or tool calls here.
    streaming = "text/event-stream" in response.headers.get("Content-Type", "").lower()
    if not streaming:
        try:
            data = response.json()
        except ValueError as exc:
            raise RuntimeError("自动化模型未返回有效 JSON") from exc
        if stopped():
            return _automation_result("", "cancelled")
        if not isinstance(data, dict) or data.get("error") is not None or not data.get("choices"):
            raise RuntimeError("自动化模型未返回有效回复")
        choice = data["choices"][0]
        message = choice.get("message") if isinstance(choice, dict) else None
        if not isinstance(message, dict) or message.get("tool_calls") or message.get("function_call"):
            raise RuntimeError("自动化模型回复格式异常，不接受工具调用")
        content = message.get("content") or ""
        finish = choice.get("finish_reason")
        if not isinstance(content, str) or finish not in (None, "stop", "length"):
            raise RuntimeError("自动化模型回复未正常结束")
        if mode == "fast":
            if finish == "length":
                raise RuntimeError("快动作回复被截断")
            if content:
                on_delta(content, "")
        return _automation_result("", "cancelled") if stopped() else _automation_result(content, finish, data.get("usage"))

    if mode != "fast":
        raise RuntimeError("该自动化模式要求非流式回复，服务返回了 SSE")
    chunks: list[str] = []
    finish = None
    usage = None
    end_marker = False
    # A small command must not wait for the requests default 512-byte buffer before dispatch.
    for raw in response.iter_lines(chunk_size=1):
        if stopped():
            return _automation_result("", "cancelled")
        line = raw.decode("utf-8").strip() if isinstance(raw, bytes) else raw.strip()
        if line.startswith("event:") and line[6:].strip() == "error":
            raise RuntimeError("快动作流报告错误，已丢弃未结束的指令")
        if not line.startswith("data:"):
            continue
        value = line[5:].strip()
        if value == "[DONE]":
            end_marker = True
            break
        if not value:
            continue
        try:
            event = json.loads(value)
        except ValueError as exc:
            raise RuntimeError("快动作流格式异常，已丢弃未结束的指令") from exc
        if not isinstance(event, dict) or event.get("error") is not None:
            raise RuntimeError("快动作流报告错误，已丢弃未结束的指令")
        if isinstance(event.get("usage"), dict):
            usage = event["usage"]
        choices = event.get("choices")
        if not choices:
            continue
        choice = choices[0]
        change = choice.get("delta") or choice.get("message") or {}
        if change.get("tool_calls") or change.get("function_call"):
            raise RuntimeError("快动作流不接受工具调用")
        if choice.get("finish_reason") is not None:
            finish = choice["finish_reason"]
            if finish != "stop":
                raise RuntimeError("快动作流被截断或未正常结束")
        content = change.get("content")
        if content:
            if not isinstance(content, str):
                raise RuntimeError("快动作回复不是文本")
            chunks.append(content)
            on_delta(content, "")
    if stopped():
        return _automation_result("", "cancelled")
    if not end_marker and finish != "stop":
        raise RuntimeError("快动作流意外断开，已丢弃未结束的指令")
    return _automation_result("".join(chunks), finish, usage)


def stream_chat(
    *,
    base_url: str,
    api_key: str,
    model: str,
    messages: list[dict[str, Any]],
    on_delta: Callable[[str, str], None],
    should_stop: Callable[[], bool] | None = None,
    temperature: float | None = None,
    max_tokens: int | None = None,
    tools: list[dict[str, Any]] | None = None,
    tool_choice: Any = None,
    reasoning_effort: str | None = None,
    automation_mode: str | None = None,
) -> dict[str, Any]:
    """请求 `/chat/completions` 并逐段回调 `on_delta(content, reasoning)`。

    返回 `{finishReason, usage, content, reasoning, toolCalls}`；网络/协议错误抛 RuntimeError。
    `messages` 的 content 可以是字符串，也可以是 OpenAI 多模态数组（供"看截图"用）。
    """
    payload: dict[str, Any] = {
        "model": (model or "").strip(),
        "messages": messages,
        "stream": True,
    }
    if temperature is not None:
        payload["temperature"] = temperature
    headers = _headers(api_key)
    stopped = should_stop or (lambda: False)
    automation_mode = check_automation_mode(automation_mode)
    if automation_mode is not None:
        if stopped():
            return _automation_result("", "cancelled")
        _automation_options(payload, base_url, automation_mode)
        if not payload["stream"]:
            headers["Accept"] = "application/json"
    else:
        if max_tokens is not None:
            payload["max_tokens"] = max_tokens
        if tools:
            payload["tools"] = tools
            if tool_choice is not None:
                payload["tool_choice"] = tool_choice
        _apply_reasoning(payload, effort=reasoning_effort, base_url=base_url, model=model)

    content_parts: list[str] = []
    reasoning_parts: list[str] = []
    tool_calls: dict[int, dict[str, Any]] = {}
    finish_reason: str | None = None
    usage: dict[str, Any] | None = None
    transport_options: dict[str, Any] = {"allow_redirects": False} if automation_mode else {}
    try:
        response = requests.post(
            chat_url(base_url),
            headers=headers,
            json=payload,
            stream=payload["stream"],
            **transport_options,
            timeout=DEFAULT_TIMEOUT,
        )
    except requests.RequestException as exc:
        raise RuntimeError(f"连不上 AI 服务：{exc}") from exc

    with response:
        if automation_mode:
            if stopped():
                return _automation_result("", "cancelled")
            if not 200 <= response.status_code < 300:
                raise RuntimeError(f"自动化模型返回 HTTP {response.status_code}")
            return _automation_response(response, automation_mode, on_delta, stopped)
        if response.status_code >= 400:
            body = redact_secrets(response.text[:400].strip(), (api_key,))
            raise RuntimeError(f"AI 服务返回 {response.status_code}：{body or response.reason}")
        # 有些兼容服务忽略 stream=true，直接回整段 JSON
        content_type = (response.headers.get("Content-Type") or "").lower()
        if "text/event-stream" not in content_type:
            try:
                data = response.json()
            except ValueError as exc:
                raise RuntimeError("AI 服务返回了无法解析的内容（不是 SSE，也不是 JSON）") from exc
            choice = (data.get("choices") or [{}])[0] or {}
            message = choice.get("message") or {}
            text = message.get("content") or ""
            reasoning = message.get("reasoning_content") or message.get("reasoning") or ""
            if text:
                on_delta(str(text), "")
                content_parts.append(str(text))
            if reasoning:
                on_delta("", str(reasoning))
                reasoning_parts.append(str(reasoning))
            usage = data.get("usage")
            finish_reason = choice.get("finish_reason")
            for index, call in enumerate(message.get("tool_calls") or []):
                tool_calls[index] = {
                    "id": call.get("id") or f"call_{index}",
                    "type": "function",
                    "function": {
                        "name": (call.get("function") or {}).get("name") or "",
                        "arguments": (call.get("function") or {}).get("arguments") or "{}",
                    },
                }
            return {
                "finishReason": finish_reason,
                "usage": usage,
                "content": "".join(content_parts),
                "reasoning": "".join(reasoning_parts),
                "toolCalls": list(tool_calls.values()),
            }

        for raw_line in response.iter_lines(decode_unicode=True):
            if should_stop is not None and should_stop():
                finish_reason = "cancelled"
                break
            if not raw_line:
                continue
            line = raw_line.decode("utf-8").strip() if isinstance(raw_line, bytes) else raw_line.strip()
            if line.startswith("data:"):
                line = line[5:].strip()
            if not line or line == "[DONE]":
                if line == "[DONE]":
                    break
                continue
            try:
                event = json.loads(line)
            except ValueError:
                continue
            if event.get("usage"):
                usage = event.get("usage")
            text, reasoning = _parse_delta(event)
            if text:
                content_parts.append(text)
            if reasoning:
                reasoning_parts.append(reasoning)
            if text or reasoning:
                on_delta(text, reasoning)
            choice = (event.get("choices") or [{}])[0] or {}
            for call in (choice.get("delta") or {}).get("tool_calls") or []:
                index = int(call.get("index") or 0)
                entry = tool_calls.setdefault(
                    index,
                    {"id": "", "type": "function", "function": {"name": "", "arguments": ""}},
                )
                if call.get("id"):
                    entry["id"] = call["id"]
                function = call.get("function") or {}
                if function.get("name"):
                    entry["function"]["name"] = function["name"]
                if function.get("arguments"):
                    entry["function"]["arguments"] += function["arguments"]
            if choice.get("finish_reason"):
                finish_reason = choice.get("finish_reason")

    final_calls = []
    for index in sorted(tool_calls):
        call = tool_calls[index]
        if not call["id"]:
            call["id"] = f"call_{index}"
        final_calls.append(call)
    return {
        "finishReason": finish_reason,
        "usage": usage,
        "content": "".join(content_parts),
        "reasoning": "".join(reasoning_parts),
        "toolCalls": final_calls,
    }


def list_models(*, base_url: str, api_key: str) -> list[str]:
    """`GET {base}/models` 的模型 id 列表（通配模型不在列表里也能手填）。"""
    try:
        response = requests.get(models_url(base_url), headers=_headers(api_key), timeout=(10.0, 30.0))
    except requests.RequestException as exc:
        raise RuntimeError(f"连不上 AI 服务：{exc}") from exc
    if response.status_code >= 400:
        body = redact_secrets(response.text[:300], (api_key,))
        raise RuntimeError(f"AI 服务返回 {response.status_code}：{body}")
    try:
        data = response.json()
    except ValueError as exc:
        raise RuntimeError("模型列表不是 JSON") from exc
    items = data.get("data") if isinstance(data, dict) else None
    if not isinstance(items, list):
        return []
    out: list[str] = []
    for item in items:
        if isinstance(item, dict) and item.get("id"):
            out.append(str(item["id"]))
        elif isinstance(item, str):
            out.append(item)
    return sorted(set(out))


class ChatJobs:
    """记录正在跑的请求，供 `ai.chat.cancel` 取消。"""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._stop: dict[str, threading.Event] = {}

    def begin(self, request_id: str) -> threading.Event:
        event = threading.Event()
        with self._lock:
            self._stop[request_id] = event
        return event

    def cancel(self, request_id: str) -> None:
        with self._lock:
            event = self._stop.get(request_id)
        if event is not None:
            event.set()

    def cancel_all(self) -> int:
        """取消所有正在跑的 AI 会话请求，返回取消的请求数。"""
        with self._lock:
            events = list(self._stop.values())
        for event in events:
            event.set()
        return len(events)

    def finish(self, request_id: str) -> None:
        with self._lock:
            self._stop.pop(request_id, None)


__all__ = ["ChatJobs", "chat_url", "list_models", "models_url", "stream_chat"]
