"""Persistent keyboard tool definitions for Windows duplex control."""

from typing import Any


def _key_tool(name: str, description: str, field: str = "") -> dict[str, Any]:
    return {
        "type": "function",
        "function": {
            "name": name,
            "description": "Windows：" + description,
            "parameters": {
                "type": "object",
                "properties": {field: {"type": "string"}} if field else {},
                "required": [field] if field else [],
                "additionalProperties": False,
            },
        },
    }


HELD_KEY_TOOLS = [
    _key_tool("key_down", "持续按住一个键直到松开，保留已按住的键。key 如 w、shift。只调用一次。", "key"),
    _key_tool("key_up", "仅松开指定键，其他键继续按住。", "key"),
    _key_tool("set_held_keys", "一次设置全部持续按键，keys 为加号分隔的键名，如 w+a 或 w+shift。", "keys"),
    _key_tool("release_all", "松开本次双工控制按住的所有键。"),
    _key_tool("get_input_state", "查询本次控制按住的键，不改变按键状态。"),
]
