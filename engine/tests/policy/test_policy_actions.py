"""策略动作解析（`skill.params.action`）：与流程图的「动作」组对齐。

覆盖 click / double_click / long_press / touch / swipe / key / text / delay 的参数校验；
运行语义（点按/长按/双击的点击次数）由 `action_exec` 的既有测试保证。
"""

from __future__ import annotations

import pytest

from gamepilot.core.policy.policy_execution import POLICY_ACTION_KINDS, parse_action


def test_action_kinds_cover_flow_actions() -> None:
    for kind in ("click", "double_click", "long_press", "touch", "swipe", "key", "text", "delay"):
        assert kind in POLICY_ACTION_KINDS


def test_click_family() -> None:
    assert parse_action({"type": "click", "x": 0.5, "y": 0.5}).kind == "click"
    assert parse_action({"type": "tap", "target": "ok"}).target == "ok"
    assert parse_action({"type": "double_click", "target": "ok"}).kind == "double_click"
    pressed = parse_action({"type": "long_press", "x": 0.2, "y": 0.8, "duration_ms": 800})
    assert pressed.kind == "long_press"
    assert pressed.duration_ms == 800
    # 长按不给时长时默认 600ms（与流程图点击的默认一致）
    assert parse_action({"type": "long_press", "x": 0.2, "y": 0.8}).duration_ms == 600


def test_click_requires_target_or_coords() -> None:
    with pytest.raises(ValueError, match="target"):
        parse_action({"type": "double_click"})
    with pytest.raises(ValueError, match="duration_ms"):
        parse_action({"type": "long_press", "x": 0.5, "y": 0.5, "duration_ms": 0})


def test_touch_phases() -> None:
    for phase in ("down", "move", "up"):
        parsed = parse_action({"type": "touch", "phase": phase, "x": 0.3, "y": 0.7})
        assert parsed.kind == "touch"
        assert parsed.phase == phase
        assert (parsed.x, parsed.y) == (0.3, 0.7)
    with pytest.raises(ValueError, match="phase"):
        parse_action({"type": "touch", "phase": "tap", "x": 0.5, "y": 0.5})
    with pytest.raises(ValueError, match="x 与 y"):
        parse_action({"type": "touch", "phase": "down"})


def test_other_actions_still_parse() -> None:
    assert parse_action({"type": "swipe", "x": 0.5, "y": 0.8, "to": [0.5, 0.2], "duration_ms": 300}).kind == "swipe"
    assert parse_action({"type": "key", "name": "back"}).name == "back"
    assert parse_action({"type": "text", "text": "hello"}).text == "hello"
    assert parse_action({"type": "delay", "duration_ms": 200}).duration_ms == 200
