"""Wire-level input and turn markers for direct realtime control."""

from __future__ import annotations

import base64
from typing import Any

from .redact import redact_secrets


def validate_turn_frame(encoded: str) -> str:
    """Reject bad or oversized wire data before handing a turn to a provider."""
    limit = 8 * 1_048_576
    if len(encoded) > 4 * ((limit + 2) // 3):
        raise ValueError("实时画面过大")
    try:
        jpeg = base64.b64decode(encoded, validate=True)
    except ValueError as error:
        raise ValueError("画面不是有效的 Base64") from error
    if len(jpeg) > limit or not jpeg.startswith(b"\xff\xd8") or not jpeg.endswith(b"\xff\xd9"):
        raise ValueError("需要有效的 JPEG 画面")
    return encoded


def realtime_turn_content(text: str, *, continuation: bool) -> str:
    content = redact_secrets(text.strip())
    if not content or len(content) > 8000:
        raise ValueError("实时指令必须为 1 到 8000 个字符")
    if continuation:
        return "【操作后检查】仍是原目标。先查看随附的新画面，再决定下一步或结束。\n" + content
    return "【用户新指令】请以这个目标替换先前的目标。\n" + content


def realtime_tools(device_tools: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Use native function calls for both device operations and turn markers."""
    tools: list[dict[str, Any]] = []
    for tool in device_tools:
        function = tool["function"]
        description = function.get("description", "")
        # Never leak the legacy task router's instructions into a direct-control session.
        description = "。".join(part for part in description.split("。") if "Agent" not in part)
        tools.append({**tool, "function": {**function, "description": description}})
    for name, description in (
        ("say", "向用户显示简短回复；不操作设备，也不表示目标完成。"),
        ("done", "已经在画面上核对了目标结果，结束当前目标。可用 text 概括结果。"),
        ("noop", "当前无需回应或操作，结束本轮并等待新的用户输入。"),
    ):
        schema: dict[str, Any] = {
            "type": "object",
            "properties": {} if name == "noop" else {"text": {"type": "string"}},
            "additionalProperties": False,
        }
        if name == "say":
            schema["required"] = ["text"]
        tools.append({"type": "function", "function": {"name": name, "description": description, "parameters": schema}})
    return tools


def format_live_instruction(text: str) -> str:
    content = redact_secrets(text.strip())
    if not content:
        raise ValueError("用户指令不能为空")
    if len(content) > 8000:
        raise ValueError("用户指令过长")
    return (
        "【GamePilot 用户文字指令】这是用户通过输入框发来的最新指令，"
        "与用户语音具有相同优先级。替换旧的操作目标，结合最新画面，直接调用设备工具逐步执行；"
        "不创建后台任务。普通问答直接回答。\n" + content
    )
