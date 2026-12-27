"""按平台创建全局输入监听器（不可用/不支持的平台返回 None）。"""

from __future__ import annotations

import sys
from collections.abc import Callable
from typing import Any

from ..core.user_input import UserInputEvent


def create_input_monitor(on_event: Callable[[UserInputEvent], None]) -> Any | None:
    if sys.platform == "win32":
        from .win32_input_tap import WindowsInputMonitor

        return WindowsInputMonitor(on_event, mouse_takeover=True)
    if sys.platform == "darwin":
        from .macos_input_tap import MacInputMonitor

        return MacInputMonitor(on_event)
    return None
