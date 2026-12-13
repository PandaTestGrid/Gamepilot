"""Validate text references and encode them in the worker's reference configuration."""

from __future__ import annotations

from typing import Any

TEXT_REFERENCE_PREFIX = "text-prompt://"


def text_prompts(raw: object) -> list[dict[str, str]]:
    if raw is None:
        return []
    if not isinstance(raw, list):
        raise ValueError("textPrompts 必须是数组")
    result = []
    for item in raw:
        if not isinstance(item, dict):
            raise ValueError("textPrompts 每项必须是 {label,text} 对象")
        label, text = item.get("label"), item.get("text")
        if not isinstance(label, str) or not label.strip() or not isinstance(text, str) or not text.strip():
            raise ValueError("textPrompts 的 label 和 text 必须是非空字符串")
        result.append({"label": label.strip(), "text": text.strip()})
    return result


def reference_config(prompts: list[dict[str, str]]) -> list[dict[str, Any]]:
    # Keep the existing worker config envelope/cache signature. These are references,
    # never filesystem paths; the worker decodes them before loading visual images.
    return [{"path": TEXT_REFERENCE_PREFIX + item["text"], "rect": [], "label": item["label"]} for item in prompts]
