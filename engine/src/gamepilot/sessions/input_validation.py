"""Validation for owner-scoped realtime input; no device or session state."""

from __future__ import annotations

import math
from typing import Any

from .agent_input import validate_control_owner


def validate_realtime_input(owner: object, event: object) -> tuple[str, dict[str, Any]]:
    """Validate before acquiring input ownership or touching a controller; never coerce identities."""
    owner = validate_control_owner(owner)
    if not isinstance(event, dict):
        raise ValueError("event 必须是对象")
    kind = event.get("type")
    fields = {
        "touch": ({"type", "phase", "pointerId", "x", "y"}, set()),
        "key": ({"type", "phase", "keycode"}, {"repeat", "metastate"}),
        "scroll": ({"type", "x", "y", "hscroll", "vscroll"}, {"buttons"}),
        "text": ({"type", "text"}, set()),
        "release": ({"type"}, set()),
    }
    if not isinstance(kind, str) or kind not in fields:
        raise ValueError("event.type 必须是 touch/key/scroll/text/release")
    required, optional = fields[kind]
    if not required <= event.keys() or event.keys() - required - optional:
        raise ValueError(f"{kind} event 字段缺失或包含未知字段")

    def integer(name: str, maximum: int) -> None:
        value = event[name]
        if type(value) is not int or not 0 <= value <= maximum:
            raise ValueError(f"{name} 必须是 0..{maximum} 整数")

    def number(name: str, *, coordinate: bool = False) -> None:
        value = event[name]
        try:
            valid = type(value) in (int, float) and math.isfinite(value)
        except OverflowError:
            valid = False
        if not valid or (coordinate and not 0 <= value <= 1):
            raise ValueError(f"{name} 必须是{' [0,1] 内的' if coordinate else ''}有限数字")

    if kind in ("touch", "scroll"):
        number("x", coordinate=True)
        number("y", coordinate=True)
    if kind == "touch":
        if event["phase"] not in ("down", "move", "up"):
            raise ValueError("touch.phase 必须是 down/move/up")
        integer("pointerId", 9)
    elif kind == "key":
        if event["phase"] not in ("down", "up"):
            raise ValueError("key.phase 必须是 down/up")
        integer("keycode", 0x7FFFFFFF)
        for name in ("repeat", "metastate"):
            if name in event:
                integer(name, 0xFFFFFFFF)
    elif kind == "scroll":
        number("hscroll")
        number("vscroll")
        if "buttons" in event:
            integer("buttons", 0xFFFFFFFF)
    elif kind == "text" and not isinstance(event["text"], str):
        raise ValueError("text 必须是字符串")
    return owner, dict(event)
