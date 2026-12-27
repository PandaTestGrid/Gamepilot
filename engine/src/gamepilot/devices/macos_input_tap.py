"""macOS 全局键盘/鼠标监听（listen-only CGEventTap），把输入转成 `UserInputEvent`。

需要辅助功能/输入监控权限；拿不到权限时 CGEventTapCreate 返回 None，监听直接停用并记日志，
不会影响引擎其它功能。只监听、不拦截：回调原样返回事件。
"""

from __future__ import annotations

import logging
import sys
import threading
import time
from collections.abc import Callable
from typing import Any

from ..core.user_input import UserInputEvent

logger = logging.getLogger("gamepilot.devices.macos_input_tap")

_KEY_DOWN = "kCGEventKeyDown"
_KEY_UP = "kCGEventKeyUp"
_MOUSE_DOWN = ("kCGEventLeftMouseDown", "kCGEventRightMouseDown", "kCGEventOtherMouseDown")
_MOUSE_UP = ("kCGEventLeftMouseUp", "kCGEventRightMouseUp", "kCGEventOtherMouseUp")
_MOUSE_MOVE = (
    "kCGEventMouseMoved",
    "kCGEventLeftMouseDragged",
    "kCGEventRightMouseDragged",
    "kCGEventOtherMouseDragged",
)
_SCROLL = ("kCGEventScrollWheel",)
_FLAGS_CHANGED = "kCGEventFlagsChanged"
_ALL_EVENT_NAMES = (
    _KEY_DOWN,
    _KEY_UP,
    _FLAGS_CHANGED,
    *_MOUSE_DOWN,
    *_MOUSE_UP,
    *_MOUSE_MOVE,
    *_SCROLL,
)
_VK_ESCAPE = 53
_KEY_NAMES = {
    59: "ctrl",
    62: "ctrl",
    56: "shift",
    60: "shift",
    58: "alt",
    61: "alt",
    55: "cmd",
    54: "cmd",
    49: "space",
}
_MODIFIER_FLAGS = {
    59: "kCGEventFlagMaskControl",
    62: "kCGEventFlagMaskControl",
    56: "kCGEventFlagMaskShift",
    60: "kCGEventFlagMaskShift",
    58: "kCGEventFlagMaskAlternate",
    61: "kCGEventFlagMaskAlternate",
    55: "kCGEventFlagMaskCommand",
    54: "kCGEventFlagMaskCommand",
}


def _kind_for(quartz: Any, event_type: int) -> str | None:
    def same(name: str) -> bool:
        value = getattr(quartz, name, None)
        return value is not None and event_type == value

    if same(_KEY_DOWN):
        return "key_down"
    if same(_KEY_UP):
        return "key_up"
    if any(same(name) for name in _MOUSE_DOWN):
        return "mouse_down"
    if any(same(name) for name in _MOUSE_UP):
        return "mouse_up"
    if any(same(name) for name in _MOUSE_MOVE):
        return "mouse_move"
    if any(same(name) for name in _SCROLL):
        return "scroll"
    return None


def event_from_quartz(
    quartz: Any, event_type: int, event: Any, t: float
) -> UserInputEvent | None:
    try:
        tag = int(
            quartz.CGEventGetIntegerValueField(
                event, getattr(quartz, "kCGEventSourceUserData", 42)
            )
        )
    except Exception:
        tag = 0
    flags_changed = getattr(quartz, _FLAGS_CHANGED, None)
    if flags_changed is not None and event_type == flags_changed:
        try:
            keycode = int(
                quartz.CGEventGetIntegerValueField(event, quartz.kCGKeyboardEventKeycode)
            )
            flag_name = _MODIFIER_FLAGS.get(keycode)
            key = _KEY_NAMES.get(keycode, "")
            if flag_name is None or not key:
                return None
            mask = int(getattr(quartz, flag_name, 0))
            flags = int(quartz.CGEventGetFlags(event))
            return UserInputEvent(
                kind="key_down" if flags & mask else "key_up", tag=tag, t=t, key=key
            )
        except Exception:
            return None
    kind = _kind_for(quartz, event_type)
    if kind is None:
        return None
    escape = False
    key = ""
    if kind in ("key_down", "key_up"):
        try:
            keycode = int(
                quartz.CGEventGetIntegerValueField(event, quartz.kCGKeyboardEventKeycode)
            )
            escape = kind == "key_down" and keycode == _VK_ESCAPE
            key = _KEY_NAMES.get(keycode, "")
        except Exception:
            escape = False
    return UserInputEvent(kind=kind, tag=tag, t=t, escape=escape, key=key)


class MacInputMonitor:
    def __init__(self, on_event: Callable[[UserInputEvent], None]) -> None:
        self._on_event = on_event
        self._stopping = threading.Event()
        self._ready = threading.Event()
        self._ok = False
        self._started = False
        self._loop: Any = None
        self._tap: Any = None
        self._source: Any = None
        self._callback: Any = None

    def start(self) -> bool:
        if sys.platform != "darwin":
            return False
        if self._started:
            return self._ok
        self._started = True
        threading.Thread(target=self._run, name="input-tap", daemon=True).start()
        self._ready.wait(1.5)
        return self._ok

    def stop(self) -> None:
        self._stopping.set()
        loop = self._loop
        if loop is not None:
            try:
                self._cf().CFRunLoopStop(loop)
            except Exception:
                logger.debug("停止 macOS 输入监听失败", exc_info=True)

    @staticmethod
    def _cf() -> Any:
        import importlib

        try:
            return importlib.import_module("CoreFoundation")
        except Exception:
            import Quartz

            return Quartz

    def _run(self) -> None:
        try:
            import Quartz

            mask = 0
            for name in _ALL_EVENT_NAMES:
                value = getattr(Quartz, name, None)
                if value is not None:
                    # CGEventMaskBit(type) = 1 << type
                    mask |= 1 << int(value)

            def callback(_proxy: Any, event_type: int, event: Any, _refcon: Any) -> Any:
                if not self._stopping.is_set():
                    try:
                        converted = event_from_quartz(Quartz, event_type, event, time.monotonic())
                        if converted is not None:
                            self._on_event(converted)
                    except Exception:
                        logger.exception("处理 macOS 系统输入事件失败")
                return event

            self._callback = callback
            tap = Quartz.CGEventTapCreate(
                Quartz.kCGSessionEventTap,
                Quartz.kCGHeadInsertEventTap,
                Quartz.kCGEventTapOptionListenOnly,
                mask,
                callback,
                None,
            )
            if not tap:
                logger.warning(
                    "全局输入监听不可用（需要辅助功能/输入监控权限）；Esc×2 急停不可用"
                )
                self._ready.set()
                return
            cf = self._cf()
            source = cf.CFMachPortCreateRunLoopSource(None, tap, 0)
            loop = cf.CFRunLoopGetCurrent()
            cf.CFRunLoopAddSource(loop, source, cf.kCFRunLoopCommonModes)
            Quartz.CGEventTapEnable(tap, True)
            self._tap = tap
            self._source = source
            self._loop = loop
            self._ok = True
            self._ready.set()
            cf.CFRunLoopRun()
        except Exception:
            logger.exception("macOS 输入监听线程失败")
            self._ready.set()
        finally:
            self._ok = False
