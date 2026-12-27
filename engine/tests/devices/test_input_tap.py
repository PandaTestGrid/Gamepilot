"""Windows 低级键盘消息 → UserInputEvent。"""

from __future__ import annotations

from gamepilot.devices.win32_input_tap import keyboard_event


def test_keyboard_events_keep_escape_and_tag() -> None:
    down = keyboard_event(0x0100, 0x1B, 123, 1.0)
    assert down is not None
    assert (down.kind, down.escape, down.tag) == ("key_down", True, 123)
    up = keyboard_event(0x0101, 0x41, 0, 2.0)
    assert up is not None
    assert (up.kind, up.escape) == ("key_up", False)
    assert keyboard_event(0x0999, 0x41, 0, 3.0) is None


def test_keyboard_events_map_modifiers_and_space_for_push_to_talk() -> None:
    assert keyboard_event(0x0100, 0xA2, 0, 0.0).key == "ctrl"  # type: ignore[union-attr]
    assert keyboard_event(0x0100, 0xA0, 0, 0.0).key == "shift"  # type: ignore[union-attr]
    assert keyboard_event(0x0100, 0xA4, 0, 0.0).key == "alt"  # type: ignore[union-attr]
    assert keyboard_event(0x0100, 0x20, 0, 0.0).key == "space"  # type: ignore[union-attr]
