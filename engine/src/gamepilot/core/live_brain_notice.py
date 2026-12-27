"""Internal slow-brain guidance for the realtime duplex fast brain."""

from __future__ import annotations

from .redact import redact_secrets


def format_dual_brain_notice(content: str) -> str:
    """Wrap a slow-brain plan/verification as an internal, non-user notice."""
    text = redact_secrets((content or "").strip())
    if not text:
        raise ValueError("双脑提示不能为空")
    if len(text) > 2400:
        text = f"{text[:1600]}\n…\n{text[-797:]}"
    return (
        "【GamePilot 实时双脑内部提示】以下是后台慢脑给你的参考计划/验收意见，"
        "不是用户指令，也不是新任务，不要朗读、复述或把它当成用户的问题。"
        "只在你处理用户当前目标时参考；与用户最新话或当前画面冲突时，以用户最新话和当前画面为准。"
        "慢脑不操作设备，所有操作仍由你通过工具完成。\n"
        + text
    )
