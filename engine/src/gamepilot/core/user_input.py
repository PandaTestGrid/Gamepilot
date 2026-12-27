"""全局用户输入仲裁：Esc 连按两次急停、用户操作打断前台自动化。

纯逻辑，不依赖任何平台 API；平台监听器（Windows 低级钩子 / macOS event tap）把
系统事件转成 `UserInputEvent` 喂给 `InputArbiter`。
"""

from __future__ import annotations

from dataclasses import dataclass
from enum import StrEnum

#: 打在 GamePilot 自己注入的输入事件上的标记（Windows dwExtraInfo / macOS eventSourceUserData）。
#: 与 Freefall 的 EVENT_TAG 相同；监听器靠它忽略自己的输入，避免自动化把自己急停掉。
INPUT_EVENT_TAG = 0x05C7D1FE

ESC_KILL_WINDOW_S = 1.0
MOVE_BURST_WINDOW_S = 0.25
MOVE_BURST_COUNT = 3

#: 全局按住说话（PTT）默认快捷键：Ctrl + Alt + Space（避开常见输入法切换组合）。
PUSH_TO_TALK_KEYS = frozenset({"ctrl", "alt", "space"})


class InputDecision(StrEnum):
    IGNORE = "ignore"
    INTERRUPT = "interrupt"
    KILL = "kill"


@dataclass(frozen=True, slots=True)
class UserInputEvent:
    """一条系统输入。

    `kind`: key_down / key_up / mouse_down / mouse_up / mouse_move / scroll；
    `escape`: 仅 key_down 有意义；`tag`: 注入来源标记（自身输入 = INPUT_EVENT_TAG）。
    """

    kind: str
    tag: int = 0
    t: float = 0.0
    escape: bool = False
    key: str = ""
    pointer_session: str | None = None


class InputArbiter:
    def __init__(self) -> None:
        self._last_escape: float | None = None
        self._moves: list[float] = []

    def reset(self) -> None:
        self._last_escape = None
        self._moves.clear()

    def observe(self, event: UserInputEvent, agent_busy: bool) -> InputDecision:
        if event.tag == INPUT_EVENT_TAG:
            return InputDecision.IGNORE
        if event.kind == "key_down" and event.escape:
            if (
                self._last_escape is not None
                and 0.0 <= event.t - self._last_escape <= ESC_KILL_WINDOW_S
            ):
                self._last_escape = None
                return InputDecision.KILL
            self._last_escape = event.t
            return InputDecision.INTERRUPT if agent_busy else InputDecision.IGNORE
        if not agent_busy:
            return InputDecision.IGNORE
        if event.kind in ("key_down", "mouse_down", "scroll"):
            return InputDecision.INTERRUPT
        if event.kind == "mouse_move":
            self._moves = [t for t in self._moves if event.t - t <= MOVE_BURST_WINDOW_S]
            self._moves.append(event.t)
            return InputDecision.INTERRUPT if len(self._moves) >= MOVE_BURST_COUNT else InputDecision.IGNORE
        return InputDecision.IGNORE


class PushToTalk:
    """按住组合键说话：组合键完整按下时返回 down，松开任意一个键返回 up。"""

    def __init__(self, keys: frozenset[str] = PUSH_TO_TALK_KEYS) -> None:
        self._keys = keys
        self._down: set[str] = set()
        self._active = False

    def reset(self) -> None:
        self._down.clear()
        self._active = False

    def observe(self, event: UserInputEvent) -> str | None:
        if event.tag == INPUT_EVENT_TAG or event.kind not in ("key_down", "key_up"):
            return None
        if event.kind == "key_down":
            self._down.add(event.key)
        else:
            self._down.discard(event.key)
        active = self._keys <= self._down
        if active == self._active:
            return None
        self._active = active
        return "down" if active else "up"
