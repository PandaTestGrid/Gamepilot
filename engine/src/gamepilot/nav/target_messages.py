"""User-facing target-tracking failures, separate from machine reason codes."""

_MESSAGES = {
    "low_confidence": "未找到目标标记，请确认标记仍在画面中，必要时重新框选",
    "masked": "目标搜索区域已被排除，等待可用区域",
    "ambiguous": "发现多个相似标记，无法确定目标，请缩小目标选区",
    "resolution_changed": "画面分辨率已变化，请重新框选目标标记",
    "template_out_of_bounds": "目标参考区域超出当前画面，请重新框选目标标记",
}


def target_lost_message(reason: object) -> str:
    # Never expose unknown internal/vendor codes as user-facing errors.
    return _MESSAGES.get(reason, "未找到目标标记，已停止控制") if isinstance(reason, str) else "未找到目标标记，已停止控制"
