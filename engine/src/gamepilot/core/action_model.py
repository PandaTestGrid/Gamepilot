"""GameScaling 游戏操作模型（OpenAI 兼容 `/chat/completions`，非流式）。

和 `ai_chat` 的区别：这是「帧 → 动作」的策略模型，不是聊天 / 工具代理。
- 输入：system（游戏规则 + 键位）+ 历史（最近几帧 + 对应动作）+ 当前帧；
- 输出：`<|action_start|>X Y Z ; g1 ; ... ; g6<|action_end|>` 动作串；
- 两种推理模式（见 docs/API.md §12）：
  - `llamacpp`（当前服务）：消息以 user 结尾，模板自动补 assistant 预填，不传扩展参数；
  - `vllm`：最后必须带 assistant 预填 `<think>\\n\\n</think>`，并传
    `continue_final_message=true` / `add_generation_prompt=false` / `skip_special_tokens=false`。
"""

from __future__ import annotations

from typing import Any

import requests

ACTION_START = "<|action_start|>"
ACTION_END = "<|action_end|>"
_ASSISTANT_PREFIX = "<think>\n\n</think>"
_CHAT_PATH = "/chat/completions"
DEFAULT_TIMEOUT = (10.0, 600.0)


def chat_url(base_url: str) -> str:
    """把 base URL 或完整端点规整成 `/chat/completions`。"""
    text = (base_url or "").strip().rstrip("/")
    if not text:
        raise RuntimeError("没有填写 Base URL")
    if text.endswith(_CHAT_PATH):
        return text
    return f"{text}{_CHAT_PATH}"


def _image_content(image: str) -> dict[str, Any]:
    url = image if image.startswith("data:") else f"data:image/jpeg;base64,{image}"
    return {"type": "image_url", "image_url": {"url": url}}


def user_turn(image: str) -> dict[str, Any]:
    return {
        "role": "user",
        "content": [
            {"type": "text", "text": "current game screen"},
            _image_content(image),
        ],
    }


def build_messages(
    *,
    system: str,
    history: list[dict[str, Any]],
    image: str,
    mode: str,
) -> list[dict[str, Any]]:
    """按模式拼消息：`llamacpp` 以 user 结尾，`vllm` 以 assistant 预填结尾。"""
    messages: list[dict[str, Any]] = [{"role": "system", "content": system}]
    for item in history or []:
        frame = str(item.get("image") or "")
        action = str(item.get("action") or "")
        if not frame:
            continue
        messages.append(user_turn(frame))
        messages.append({"role": "assistant", "content": action})
    messages.append(user_turn(image))
    if mode == "vllm":
        messages.append({"role": "assistant", "content": _ASSISTANT_PREFIX})
    return messages


def build_payload(
    *,
    model: str,
    messages: list[dict[str, Any]],
    mode: str,
    temperature: float | None,
    max_tokens: int | None,
) -> dict[str, Any]:
    payload: dict[str, Any] = {
        "model": (model or "").strip(),
        "messages": messages,
        "temperature": 1.0 if temperature is None else temperature,
        "max_tokens": 512 if max_tokens is None else max_tokens,
        "stop": [ACTION_END],
    }
    if mode == "vllm":
        payload.update(
            {
                "continue_final_message": True,
                "add_generation_prompt": False,
                "skip_special_tokens": False,
            }
        )
    return payload


def _headers(api_key: str) -> dict[str, str]:
    headers = {"Content-Type": "application/json"}
    key = (api_key or "").strip()
    if key:
        headers["Authorization"] = f"Bearer {key}"
    return headers


def predict(
    *,
    base_url: str,
    api_key: str,
    model: str,
    messages: list[dict[str, Any]],
    mode: str,
    temperature: float | None = None,
    max_tokens: int | None = None,
    timeout: float = 600.0,
) -> str:
    """请求 `/chat/completions`（非流式），返回 assistant 的 content 原文。"""
    payload = build_payload(
        model=model,
        messages=messages,
        mode=mode,
        temperature=temperature,
        max_tokens=max_tokens,
    )
    # Multimodal token cost depends on the server's image encoder, not JPEG bytes.
    # On an explicit context rejection, remove complete oldest history turns only.
    # Keep the system rules, current image and optional vLLM assistant prefix intact.
    current_messages = list(messages)
    while True:
        payload["messages"] = current_messages
        try:
            response = requests.post(
                chat_url(base_url),
                headers=_headers(api_key),
                json=payload,
                timeout=timeout,
            )
        except requests.RequestException as exc:
            raise RuntimeError(f"连不上操作模型服务：{exc}") from exc
        if response.status_code < 400:
            break
        context_error = response.status_code in (400, 413) and any(
            marker in response.text.lower()
            for marker in ("exceed_context_size", "context_length_exceeded", "exceeds the available context size")
        )
        first = 1 if current_messages and current_messages[0].get("role") == "system" else 0
        has_history_pair = (
            len(current_messages) > first + 2
            and current_messages[first].get("role") == "user"
            and current_messages[first + 1].get("role") == "assistant"
            and current_messages[first + 2].get("role") == "user"
        )
        if context_error and has_history_pair:
            current_messages = current_messages[:first] + current_messages[first + 2 :]
            continue
        if context_error:
            raise RuntimeError("操作模型上下文不足：已移除所有历史仍超限，请降低画质、缩短任务规则或增大服务上下文")
        raise RuntimeError(f"操作模型返回 {response.status_code}：{response.text[:400]}")
    try:
        data = response.json()
    except ValueError as exc:
        raise RuntimeError("操作模型返回了非 JSON 内容") from exc
    choice = (data.get("choices") or [{}])[0] or {}
    message = choice.get("message") or {}
    content = message.get("content")
    if not isinstance(content, str) or not content:
        raise RuntimeError("操作模型没有返回动作内容")
    return content


__all__ = [
    "ACTION_END",
    "ACTION_START",
    "build_messages",
    "build_payload",
    "chat_url",
    "predict",
]
