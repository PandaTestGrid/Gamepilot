"""Independent AI assistant owned by the memory modifier extension.

This module uses its own OpenAI-compatible configuration stored in the extension
data directory. It does not touch the platform AI chat or its settings.
"""

from __future__ import annotations

import json
import math
import uuid
from pathlib import Path
from typing import Any, Callable

from ai_stream import StreamCancelled, stream_completion

ChatCancelled = StreamCancelled

_TOOLS_PATH = Path(__file__).resolve().parent / "ai-tools.json"

TOOL_ROUTES: dict[str, tuple[str, bool]] = {
    "memory_follow_screen": ("process.follow", True),
    "memory_list_modules": ("process.info", False),
    "memory_read": ("memory.read", False),
    "memory_write": ("memory.write", False),
    "memory_scan_first": ("scan.first", False),
    "memory_scan_next": ("scan.next", False),
    "memory_scan_unknown": ("scan.unknown", False),
    "memory_scan_reset": ("scan.reset", False),
    "memory_pointer_scan": ("pointer.scan", False),
    "memory_aob_scan": ("aob.scan", False),
    "memory_freeze": ("freeze.add", False),
    "memory_unfreeze": ("freeze.remove", False),
}

SYSTEM_PROMPT = """你是 GamePilot 内存修改器的独立 AI 助手，只通过本插件提供的工具操作内存。
先调用 memory_follow_screen 跟随当前画面选中的 Windows 窗口进程，再做读取、扫描或修改。
找坐标优先试 float/double，整数属性用 int32/uint32；知道当前值用 memory_scan_first；不知道初始值先用 memory_scan_unknown 做快照，再让角色移动或状态改变，用 memory_scan_next 的 changed/increased/decreased/unchanged 反复缩小候选。候选稳定后用 memory_pointer_scan 找指针链、memory_aob_scan 找特征码。
不要一次给用户几十个候选；过滤后选最可靠的少量结果。写内存前确认目标地址和类型，写后用 memory_read 读回验证；不确定时如实说明，不要编造结果。
需要用户在游戏里手动完成一个动作、确认是否继续、或让用户选择下一步时，必须调用 request_user_action 并等待用户点击或回复，不要只口头说一句让用户操作后就直接结束回复。
request_user_action 的 options 只放可以直接作为完整回答的简短选项。需要用户输入具体数值或文字时，不要在 options 里放“已填写在回复里”这类按钮，直接让用户在回复输入框里输入并发送。"""


def _config_path(ctx: Any) -> Path:
    directory = Path(ctx.data_dir)
    directory.mkdir(parents=True, exist_ok=True)
    return directory / "ai.json"


def load_config(ctx: Any) -> dict[str, Any]:
    path = _config_path(ctx)
    if not path.is_file():
        return {"baseUrl": "", "apiKey": "", "model": ""}
    try:
        value = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {"baseUrl": "", "apiKey": "", "model": ""}
    if not isinstance(value, dict):
        return {"baseUrl": "", "apiKey": "", "model": ""}
    return {
        "baseUrl": str(value.get("baseUrl") or ""),
        "apiKey": str(value.get("apiKey") or ""),
        "model": str(value.get("model") or ""),
    }


def save_config(ctx: Any, data: dict[str, Any]) -> dict[str, Any]:
    base_url = str(data.get("baseUrl") or "").strip()
    api_key = str(data.get("apiKey") or "").strip()
    model = str(data.get("model") or "").strip()
    if len(base_url) > 1024 or len(api_key) > 4096 or len(model) > 256:
        raise ValueError("AI 配置字段过长")
    config = {"baseUrl": base_url, "apiKey": api_key, "model": model}
    _config_path(ctx).write_text(json.dumps(config, ensure_ascii=False, indent=2), encoding="utf-8")
    return config


def _chat_path(ctx: Any) -> Path:
    directory = Path(ctx.data_dir)
    directory.mkdir(parents=True, exist_ok=True)
    return directory / "chat.json"


def load_chat(ctx: Any) -> dict[str, Any]:
    path = _chat_path(ctx)
    if not path.is_file():
        return {"messages": [], "jobId": None, "cursor": 0, "activeAssistantId": None}
    try:
        value = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {"messages": [], "jobId": None, "cursor": 0, "activeAssistantId": None}
    if not isinstance(value, dict) or not isinstance(value.get("messages"), list):
        return {"messages": [], "jobId": None, "cursor": 0, "activeAssistantId": None}
    cursor = value.get("cursor")
    return {
        "messages": value["messages"],
        "jobId": str(value.get("jobId") or "") or None,
        "cursor": cursor if isinstance(cursor, int) and cursor >= 0 else 0,
        "activeAssistantId": str(value.get("activeAssistantId") or "") or None,
    }


def save_chat(ctx: Any, data: dict[str, Any]) -> dict[str, Any]:
    messages = data.get("messages")
    if not isinstance(messages, list):
        raise ValueError("messages 必须是数组")
    messages = messages[-200:]
    job_id = str(data.get("jobId") or "") or None
    active_assistant = str(data.get("activeAssistantId") or "") or None
    raw_cursor = data.get("cursor")
    cursor = raw_cursor if isinstance(raw_cursor, int) and raw_cursor >= 0 else 0
    payload: dict[str, Any] = {
        "messages": messages,
        "jobId": job_id,
        "cursor": cursor,
        "activeAssistantId": active_assistant,
    }
    encoded = json.dumps(payload, ensure_ascii=False)
    while len(encoded.encode("utf-8")) > 4 * 1024 * 1024 and len(messages) > 1:
        messages = messages[len(messages) // 2 :]
        payload["messages"] = messages
        encoded = json.dumps(payload, ensure_ascii=False)
    _chat_path(ctx).write_text(encoded, encoding="utf-8")
    return {"saved": True, "count": len(messages)}


def _tools() -> list[dict[str, Any]]:
    try:
        value = json.loads(_TOOLS_PATH.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise RuntimeError("内存 AI 工具定义丢失") from exc
    return value if isinstance(value, list) else []


def _sanitize(value: Any, depth: int = 0) -> Any:
    if depth > 6:
        return "…"
    if isinstance(value, float):
        return value if math.isfinite(value) else str(value)
    if isinstance(value, str):
        return value if len(value) <= 4000 else f"{value[:4000]}…"
    if isinstance(value, list):
        return [_sanitize(item, depth + 1) for item in value[:40]]
    if isinstance(value, dict):
        return {str(key): _sanitize(item, depth + 1) for key, item in value.items()}
    return value


def _tool_message(result: Any) -> str:
    text = json.dumps(_sanitize(result), ensure_ascii=False)
    if len(text) <= 12000:
        return text
    return json.dumps({"truncated": True, "preview": text[:12000]}, ensure_ascii=False)


def _chat_url(base_url: str) -> str:
    text = base_url.strip().rstrip("/")
    if not text:
        raise ValueError("没有填写 Base URL")
    if text.endswith("/chat/completions"):
        return text
    return f"{text}/chat/completions"


def _history(params: dict[str, Any]) -> list[dict[str, Any]]:
    raw = params.get("messages")
    if not isinstance(raw, list) or not raw:
        raise ValueError("没有对话内容")
    messages: list[dict[str, Any]] = []
    for item in raw[-24:]:
        if not isinstance(item, dict):
            continue
        role = str(item.get("role") or "")
        content = str(item.get("content") or "").strip()
        if role not in {"user", "assistant"} or not content:
            continue
        messages.append({"role": role, "content": content[:8000]})
    if not messages:
        raise ValueError("没有可用的对话内容")
    return messages


def _execute_tool(
    ctx: Any,
    name: str,
    arguments: dict[str, Any],
    device_id: str,
    handlers: dict[str, Callable[[Any, dict[str, Any]], Any]],
) -> Any:
    route = TOOL_ROUTES.get(name)
    if route is None:
        raise ValueError(f"未知内存工具：{name}")
    method, needs_device = route
    handler = handlers.get(method)
    if handler is None:
        raise ValueError(f"内存工具不可用：{name}")
    payload = dict(arguments)
    if needs_device:
        if not device_id:
            raise RuntimeError("当前画面未选择窗口")
        payload["deviceId"] = device_id
    return handler(ctx, payload)


def chat(
    ctx: Any,
    params: dict[str, Any],
    handlers: dict[str, Callable[[Any, dict[str, Any]], Any]],
    *,
    on_event: Callable[[dict[str, Any]], None] | None = None,
    cancel: Any = None,
    ask_user: Callable[[dict[str, Any]], str] | None = None,
) -> dict[str, Any]:
    def emit(event: dict[str, Any]) -> None:
        if on_event is not None:
            on_event(event)

    config = load_config(ctx)
    base_url = str(config.get("baseUrl") or "").strip()
    model = str(config.get("model") or "").strip()
    if not base_url or not model:
        raise RuntimeError("先配置内存 AI 的 Base URL 和模型")
    url = _chat_url(base_url)
    messages: list[dict[str, Any]] = [{"role": "system", "content": SYSTEM_PROMPT}]
    messages.extend(_history(params))
    device_id = str(params.get("deviceId") or "")
    trace: list[dict[str, Any]] = []
    all_reasoning: list[str] = []
    tools = _tools()
    max_turns = 10
    for turn in range(max_turns):
        if cancel is not None and cancel.is_set():
            raise ChatCancelled()
        result = stream_completion(
            url,
            str(config.get("apiKey") or ""),
            {
                "model": model,
                "messages": messages,
                "tools": tools,
                "tool_choice": "auto",
            },
            cancel=cancel,
            on_content=lambda text: emit({"type": "delta", "text": text}),
            on_reasoning=lambda text: emit({"type": "reasoning", "text": text}),
        )
        content = str(result.get("content") or "")
        reasoning = str(result.get("reasoning") or "")
        if reasoning:
            all_reasoning.append(reasoning)
        tool_calls = result.get("tool_calls")
        if not isinstance(tool_calls, list) or not tool_calls:
            return {
                "message": content,
                "reasoning": "\n".join(all_reasoning),
                "trace": trace,
            }
        for index, call in enumerate(tool_calls):
            if isinstance(call, dict) and not call.get("id"):
                call["id"] = f"call-{turn}-{index}"
        messages.append(
            {
                "role": "assistant",
                "content": content,
                "tool_calls": tool_calls,
            }
        )
        for call_index, call in enumerate(tool_calls):
            ident = str(call.get("id") or "") if isinstance(call, dict) else ""
            function = call.get("function") if isinstance(call, dict) else None
            name = str(function.get("name") or "") if isinstance(function, dict) else ""
            raw_arguments = function.get("arguments") if isinstance(function, dict) else "{}"
            arguments: dict[str, Any] = {}
            try:
                parsed = json.loads(raw_arguments or "{}") if isinstance(raw_arguments, str) else raw_arguments
                if isinstance(parsed, dict):
                    arguments = parsed
            except ValueError:
                arguments = {}
            emit(
                {
                    "type": "tool_start",
                    "callId": ident,
                    "name": name,
                    "arguments": _sanitize(arguments),
                }
            )
            if cancel is not None and cancel.is_set():
                raise ChatCancelled()
            if name == "request_user_action":
                prompt = str(arguments.get("prompt") or "").strip()
                raw_options = arguments.get("options")
                options = (
                    [str(item).strip() for item in raw_options if str(item).strip()][:6]
                    if isinstance(raw_options, list)
                    else []
                )
                if not options:
                    options = ["已完成", "取消"]
                if not prompt:
                    result_value: Any = {"error": "prompt 不能为空"}
                    ok = False
                    error_text = "prompt 不能为空"
                elif ask_user is None:
                    result_value = {"error": "当前调用方式不支持交互"}
                    ok = False
                    error_text = "当前调用方式不支持交互"
                else:
                    request_id = f"ai-action-{turn}-{ident or call_index}-{uuid.uuid4().hex[:8]}"
                    try:
                        response_text = ask_user(
                            {
                                "requestId": request_id,
                                "prompt": prompt,
                                "options": options,
                            }
                        )
                        result_value = {"response": response_text}
                        ok = True
                        error_text = ""
                    except ChatCancelled:
                        raise
                    except Exception as exc:
                        result_value = {"error": str(exc)}
                        ok = False
                        error_text = str(exc)
                trace.append(
                    {
                        "name": name,
                        "arguments": _sanitize(arguments),
                        "ok": ok,
                        "result": _sanitize(result_value),
                    }
                )
                emit(
                    {
                        "type": "tool_end",
                        "callId": ident,
                        "name": name,
                        "ok": ok,
                        "result": _sanitize(result_value),
                        **({"error": error_text} if error_text else {}),
                    }
                )
                messages.append(
                    {
                        "role": "tool",
                        "tool_call_id": ident,
                        "content": _tool_message(result_value),
                    }
                )
                continue
            try:
                result = _execute_tool(ctx, name, arguments, device_id, handlers)
                trace.append({"name": name, "arguments": _sanitize(arguments), "ok": True, "result": _sanitize(result)})
                emit(
                    {
                        "type": "tool_end",
                        "callId": ident,
                        "name": name,
                        "ok": True,
                        "result": _sanitize(result),
                    }
                )
            except Exception as exc:
                result = {"error": str(exc)}
                trace.append({"name": name, "arguments": _sanitize(arguments), "ok": False, "error": str(exc)})
                emit(
                    {
                        "type": "tool_end",
                        "callId": ident,
                        "name": name,
                        "ok": False,
                        "error": str(exc),
                    }
                )
            messages.append(
                {
                    "role": "tool",
                    "tool_call_id": ident,
                    "content": _tool_message(result),
                }
            )
    final_message = "工具调用轮次过多，已停止；可以把目标缩小一点再试。"
    emit({"type": "delta", "text": final_message})
    return {
        "message": final_message,
        "reasoning": "",
        "trace": trace,
    }
