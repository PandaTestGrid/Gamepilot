"""apply_controller_click：有 semantic_click 的控制器先走语义点击，再回退触控。"""

from __future__ import annotations

import threading
from typing import Any

from gamepilot.core.action_exec import apply_controller_click


class FakeController:
    def __init__(self, handled: bool) -> None:
        self.handled = handled
        self.calls: list[tuple[Any, ...]] = []

    def semantic_click(self, x: float, y: float, duration: float, path: Any) -> bool:
        self.calls.append(("semantic", x, y, duration, path))
        return self.handled

    def touch(self, phase: str, x: float, y: float) -> None:
        self.calls.append(("touch", phase, x, y))


def test_semantic_click_handled_skips_touch() -> None:
    controller = FakeController(handled=True)
    apply_controller_click(
        controller,
        (0.5, 0.4),
        0.05,
        None,
        cancel_event=threading.Event(),
    )
    assert [call[0] for call in controller.calls] == ["semantic"]


def test_semantic_click_miss_falls_back_to_touch() -> None:
    controller = FakeController(handled=False)
    apply_controller_click(
        controller,
        (0.5, 0.4),
        0.05,
        None,
        cancel_event=threading.Event(),
    )
    assert [call[0] for call in controller.calls] == ["semantic", "touch", "touch"]
