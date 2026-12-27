"""Pure macOS key-combo parsing shared by the window controller and tests."""

from __future__ import annotations

import pytest

from gamepilot.devices.macos import parse_mac_combo


def test_parse_mac_combo_splits_modifiers_and_key() -> None:
    assert parse_mac_combo("Cmd+Shift+Z") == (["cmd", "shift"], "z")
    assert parse_mac_combo("ctrl+cmd+q") == (["ctrl", "cmd"], "q")
    assert parse_mac_combo("cmd+space") == (["cmd"], "space")
    assert parse_mac_combo("enter") == ([], "enter")


def test_parse_mac_combo_rejects_unknown_keys_or_modifiers() -> None:
    with pytest.raises(ValueError, match="不支持的按键"):
        parse_mac_combo("cmd+notakey")
    with pytest.raises(ValueError, match="不支持的按键"):
        parse_mac_combo("hyper+c")
    with pytest.raises(ValueError, match="不支持的按键"):
        parse_mac_combo("")
