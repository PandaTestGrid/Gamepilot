"""Validated GameProfile wire geometry and physical-key normalization."""
from __future__ import annotations

import math
from typing import Any

VECTORS = {"up": (0, -1), "left": (-1, 0), "down": (0, 1), "right": (1, 0)}
MOVEMENT_KEYS = dict(zip(VECTORS, ("w", "a", "s", "d"), strict=True))
CAMERA_KEYS = {name: "arrow" + name for name in VECTORS}


def key_name(value: Any) -> str:
    if not isinstance(value, str) or not value or len(value) > 64:
        raise ValueError("key 必须为非空按键名")
    value = value.lower()
    return {"space": " ", "spacebar": " ", "ctrl": "control"}.get(value, value)


def number(value: Any, name: str, low: float, high: float) -> float:
    try:
        valid = type(value) in (int, float) and math.isfinite(value) and low <= value <= high
    except OverflowError:
        valid = False
    if not valid:
        raise ValueError(f"{name} 必须为 {low}..{high} 有限数字")
    return float(value)


def parse_profile(raw: Any) -> dict[str, Any]:
    if not isinstance(raw, dict):
        raise ValueError("profile 必须为 GameProfile 对象")

    def control(value: Any, name: str, defaults: dict[str, str]) -> dict[str, Any]:
        if not isinstance(value, dict):
            raise ValueError(f"{name} 必须为对象")
        keys = value.get("keys", {})
        if not isinstance(keys, dict) or set(keys) - VECTORS.keys():
            raise ValueError(f"{name}.keys 必须为 up/left/down/right 对象")
        return {"centerX": number(value.get("centerX"), name + ".centerX", 0, 1),
                "centerY": number(value.get("centerY"), name + ".centerY", 0, 1),
                "keys": {direction: key_name(keys.get(direction, default)) for direction, default in defaults.items()}}

    joystick = control(raw.get("joystick"), "joystick", MOVEMENT_KEYS)
    enabled = raw["joystick"].get("enabled", True)
    if type(enabled) is not bool:
        raise ValueError("joystick.enabled 必须为布尔值")
    joystick.update(enabled=enabled, radius=number(raw["joystick"].get("radius"), "joystick.radius", .001, 1))
    camera = None
    if raw.get("camera") is not None:
        camera = control(raw["camera"], "camera", CAMERA_KEYS)
        sensitivity = number(raw["camera"].get("sensitivity", 100), "camera.sensitivity", 10, 200)
        camera["sensitivity"] = math.floor(sensitivity + .5)
    buttons = raw.get("buttons", [])
    if not isinstance(buttons, list) or len(buttons) > 256:
        raise ValueError("buttons 必须为有限大小的数组")
    parsed = []
    for button in buttons:
        if not isinstance(button, dict):
            raise ValueError("button 必须为对象")
        parsed.append({"key": key_name(button.get("key")),
                       "x": number(button.get("x"), "button.x", 0, 1),
                       "y": number(button.get("y"), "button.y", 0, 1)})
    return {"joystick": joystick, "camera": camera, "buttons": parsed}
