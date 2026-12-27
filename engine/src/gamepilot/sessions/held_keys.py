"""Keep held keys across tool calls, but never past cancellation, lost focus or heartbeat expiry."""

from __future__ import annotations

import logging
import threading
import time
from collections.abc import Callable
from typing import Any

logger = logging.getLogger(__name__)
HEARTBEAT_TIMEOUT = 5.0


class HeldKeysLease:
    def __init__(self) -> None:
        self.owner: str | None = None
        self._deadline = 0.0
        self._generation = 0
        self._controller: Any = None
        self._lock = threading.Lock()

    def renew(self, owner: str) -> None:
        # Heartbeats may arrive during a long swipe under the session input lock.
        with self._lock:
            if self.owner != owner or time.monotonic() >= self._deadline:
                raise RuntimeError("持续按键已结束")
            self._deadline = time.monotonic() + HEARTBEAT_TIMEOUT

    def update(
        self, owner: str, controller: Any, op: str, keys: list[str],
        event: threading.Event, expire: Callable[[], None],
    ) -> list[str]:
        sender = getattr(controller, "update_held_keys", None)
        if not callable(sender):
            raise ValueError("当前设备不支持持续按键")
        if self.owner is not None and self.owner != owner:
            raise RuntimeError("持续按键属于其他任务")
        first = self.owner is None
        if first:
            self._controller = controller
            self.owner = owner
        try:
            held = sender(op, keys, event)
            if not held:
                self.release(owner)
                return []
            with self._lock:
                self._deadline = time.monotonic() + HEARTBEAT_TIMEOUT
                generation = self._generation
            if first:
                threading.Thread(
                    target=self._watch, args=(generation, event, expire),
                    daemon=True, name="gamepilot-held-keys",
                ).start()
            return held
        except Exception:
            self.release(owner)
            raise

    def _watch(self, generation: int, event: threading.Event, expire: Callable[[], None]) -> None:
        while True:
            event.wait(0.1)
            with self._lock:
                if generation != self._generation:
                    return
                try:
                    focused = self._controller.held_keys.focused()
                except Exception:
                    focused = False
                if not event.is_set() and focused and time.monotonic() < self._deadline:
                    continue
                event.set()
            try:
                expire()
            except Exception:
                logger.exception("持续按键兜底释放失败")
            return

    def release(self, owner: str, *, restore: bool = True) -> None:
        with self._lock:
            if self.owner != owner:
                return
            self._controller.held_keys.release(restore=restore)
            self._generation += 1
            self.owner = None
            self._controller = None
