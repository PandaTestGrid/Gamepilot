"""全局用户输入仲裁：Esc×2 急停、自身输入忽略、用户接管。"""

from __future__ import annotations

from gamepilot.core.user_input import (
    INPUT_EVENT_TAG,
    InputArbiter,
    InputDecision,
    PushToTalk,
    UserInputEvent,
)


def key(escape: bool, t: float, tag: int = 0) -> UserInputEvent:
    return UserInputEvent(kind="key_down", tag=tag, t=t, escape=escape)


def test_escape_twice_within_one_second_kills() -> None:
    arbiter = InputArbiter()
    assert arbiter.observe(key(True, 0.0), False) is InputDecision.IGNORE
    assert arbiter.observe(key(True, 1.5), False) is InputDecision.IGNORE
    assert arbiter.observe(key(True, 2.2), True) is InputDecision.KILL


def test_agent_input_never_triggers_kill_or_interrupt() -> None:
    arbiter = InputArbiter()
    ours = key(True, 0.0, tag=INPUT_EVENT_TAG)
    assert arbiter.observe(ours, True) is InputDecision.IGNORE
    assert arbiter.observe(key(True, 0.1, tag=INPUT_EVENT_TAG), True) is InputDecision.IGNORE
    injected_mouse = UserInputEvent(kind="mouse_down", tag=INPUT_EVENT_TAG, t=0.0)
    assert arbiter.observe(injected_mouse, True) is InputDecision.IGNORE


def test_first_escape_interrupts_only_when_busy() -> None:
    arbiter = InputArbiter()
    assert arbiter.observe(key(True, 0.0), True) is InputDecision.INTERRUPT
    arbiter.reset()
    assert arbiter.observe(key(True, 0.0), False) is InputDecision.IGNORE


def test_user_input_interrupts_and_mouse_move_burst_counts() -> None:
    arbiter = InputArbiter()
    assert arbiter.observe(key(False, 0.0), True) is InputDecision.INTERRUPT
    assert arbiter.observe(UserInputEvent(kind="mouse_down", t=0.1), True) is InputDecision.INTERRUPT
    assert arbiter.observe(UserInputEvent(kind="scroll", t=0.2), True) is InputDecision.INTERRUPT
    assert arbiter.observe(UserInputEvent(kind="mouse_move", t=1.0), True) is InputDecision.IGNORE
    assert arbiter.observe(UserInputEvent(kind="mouse_move", t=1.1), True) is InputDecision.IGNORE
    assert arbiter.observe(UserInputEvent(kind="mouse_move", t=1.2), True) is InputDecision.INTERRUPT
    assert arbiter.observe(UserInputEvent(kind="key_up", t=1.3), True) is InputDecision.IGNORE


def test_push_to_talk_requires_full_chord_and_releases_on_any_key_up() -> None:
    ptt = PushToTalk()

    assert ptt.observe(UserInputEvent(kind="key_down", key="ctrl", t=0.0)) is None
    assert ptt.observe(UserInputEvent(kind="key_down", key="alt", t=0.1)) is None
    assert ptt.observe(UserInputEvent(kind="key_down", key="space", t=0.2)) == "down"
    assert ptt.observe(UserInputEvent(kind="key_down", key="space", t=0.3)) is None
    assert ptt.observe(UserInputEvent(kind="key_up", key="space", t=0.4)) == "up"
    assert ptt.observe(UserInputEvent(kind="key_up", key="alt", t=0.5)) is None


def test_push_to_talk_ignores_own_injected_keys() -> None:
    ptt = PushToTalk()
    own = UserInputEvent(kind="key_down", key="ctrl", tag=INPUT_EVENT_TAG, t=0.0)
    assert ptt.observe(own) is None
    assert ptt.observe(UserInputEvent(kind="key_down", key="space", tag=INPUT_EVENT_TAG, t=0.1)) is None
