"""Typed user goals for the realtime model; never background Agent submissions."""

from __future__ import annotations

from .redact import redact_secrets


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
