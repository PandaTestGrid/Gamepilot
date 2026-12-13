"""Private, exact-generation authority for policy navigation's tracked input path."""
from __future__ import annotations

import contextlib
import threading
from collections.abc import Callable
from typing import Any


class _PolicyNavigationInput:
    def __init__(self, session: Any, owner: str, generation: object,
                 is_current: Callable[[], bool], cancel: threading.Event) -> None:
        self.session, self.owner, self.generation = session, owner, generation
        self.is_current, self.cancel = is_current, cancel
        self.revoked = False
        self.inputs = session._inputs
        with session._input_lock:
            if not hasattr(self.inputs, "_policy_navigation"):
                self.inputs._policy_navigation = {}
            if self.inputs._policy_navigation:
                raise RuntimeError("策略导航输入尚未释放")
            self.inputs._policy_navigation[owner] = self

    def valid(self) -> bool:
        return (not self.revoked and not self.cancel.is_set() and self.is_current()
                and not self.session._stop.is_set()
                and self.inputs._policy_navigation.get(self.owner) is self)

    def check(self, *, input_locked: bool = False) -> None:
        if not self.valid():
            raise RuntimeError("策略导航已取消或运行身份过期")
        if getattr(self.session.controller, "channel", None) != "scrcpy":
            raise ValueError("自动寻路仅支持 scrcpy Android 实时输入")
        if (getattr(getattr(self.session, "jev", None), "active", False)
                or any(self.session._runner_busy(runner) for runner in list(self.session.runners.values()))):
            raise ValueError("设备有其他自动工作流运行")
        with contextlib.nullcontext() if input_locked else self.session._input_lock:
            owners = {key[0] for key in (*self.session._realtime_touches, *self.session._realtime_keys)}
            if self.session._legacy_manual_touch or owners - {self.owner}:
                raise ValueError("设备有其他手动输入 owner")

    def send(self, event: dict[str, Any]) -> None:
        self.inputs._dispatch_realtime(self.owner, event, delegation=self)

    def close(self, *, retain: bool = False) -> None:
        # Release remains legal after cancellation/stale generation; never lose uncertain UPs.
        self.revoked = True
        try:
            self.send({"type": "release"})
        finally:
            with self.session._input_lock:
                held = any(key[0] == self.owner for key in (*self.session._realtime_touches, *self.session._realtime_keys))
                if not held and not retain:
                    self.inputs._policy_navigation.pop(self.owner, None)
                self.inputs._refresh_manual_gate()
