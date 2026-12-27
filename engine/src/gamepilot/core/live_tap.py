"""MiniCPM-o click contract. Only complete, unambiguous points can reach device input."""

from __future__ import annotations

import json
import re
from typing import Any

# The provider parses FC parameters separately. A single string keeps both axes
# together even when the model closes the call after its first parameter.
TAP_TOOL = {
    "type": "function",
    "function": {
        "name": "tap_screen",
        "description": "点击当前画面中的目标。用一个 point 同时传横、纵坐标。默认左键，右键传 button=right。",
        "parameters": {
            "type": "object",
            "properties": {
                "point": {
                    "type": "string",
                    "description": "格式 x,y，例如 0.32,0.74。左上角 0,0，右下角 1,1。取目标中心，禁止像素值。",
                },
                "button": {"type": "string", "enum": ["left", "right"]},
            },
            "required": ["point"],
            "additionalProperties": False,
        },
    },
}

TAP_FORMAT = 'tap_screen 的 point 是一个字符串 "x,y"，先横后纵，两项各为 0 到 1。右键另传 button="right"。'
_NUMBER = re.compile(r"(?:[0-9]+(?:\.[0-9]+)?|\.[0-9]+)")


def _axis(value: Any) -> float:
    if isinstance(value, str) and _NUMBER.fullmatch(value.strip()):
        value = float(value)
    if type(value) not in (float, int) or not 0 <= value <= 1:
        raise ValueError("点击坐标须为 0 到 1 的数字")
    return float(value)


def _pair(point: Any) -> tuple[float, float]:
    if isinstance(point, str):
        text = point.strip()
        if (text.startswith("[") and text.endswith("]")) or (text.startswith("(") and text.endswith(")")):
            text = text[1:-1]
        point = text.replace("，", ",").split(",")
    if not isinstance(point, list) or len(point) != 2:
        raise ValueError("点击需要一对横、纵坐标")
    return _axis(point[0]), _axis(point[1])


def _unique_fields(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    fields = dict(pairs)
    if len(fields) != len(pairs):
        raise ValueError("点击参数重复")
    return fields


def tap_arguments(raw: Any) -> dict[str, Any]:
    """Translate the provider representation to the existing tap_screen(x, y, button) bridge."""
    if isinstance(raw, str):
        try:
            raw = json.loads(raw, object_pairs_hook=_unique_fields)
        except (json.JSONDecodeError, RecursionError) as exc:
            raise ValueError("点击参数格式错误") from exc
    if not isinstance(raw, dict):
        raise ValueError("点击参数格式错误")
    keys = raw.keys() - {"button"}
    if keys == {"point"}:
        x, y = _pair(raw["point"])
    elif keys == {"x", "y"}:  # Existing providers and recorded tool calls.
        x, y = _axis(raw["x"]), _axis(raw["y"])
    else:
        raise ValueError("点击需要一对横、纵坐标")
    button = raw.get("button", "left")
    if button not in ("left", "right"):
        raise ValueError("点击按键须为 left 或 right")
    return {"x": x, "y": y, "button": button}


def provider_tap_error(error: object) -> str:
    """Never echo arbitrary provider text or partially parsed arguments into model feedback."""
    detail = str(error)
    if "missing required param 'y'" in detail:
        return "点击缺少纵坐标，未发送点击"
    if "missing required param 'x'" in detail:
        return "点击缺少横坐标，未发送点击"
    return "点击坐标格式错误，未发送点击"
