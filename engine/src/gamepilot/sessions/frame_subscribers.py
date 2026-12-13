"""Short native-frame subscribers, independent of execution and display locks."""
from __future__ import annotations

import logging
import threading
from collections.abc import Callable

from ..core.frame import Frame

LOGGER = logging.getLogger(__name__)


class FrameSubscribers:
    """Callbacks may copy/enqueue frames, never encode, match, or wait on consumers."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._callbacks: dict[object, Callable[[Frame], None]] = {}

    def subscribe(self, callback: Callable[[Frame], None]) -> Callable[[], None]:
        token = object()
        with self._lock:
            self._callbacks[token] = callback

        def unsubscribe() -> None:
            with self._lock:
                self._callbacks.pop(token, None)

        return unsubscribe

    def publish(self, frame: Frame) -> None:
        with self._lock:
            callbacks = tuple(self._callbacks.items())
        for token, callback in callbacks:
            try:
                callback(frame)
            except Exception:
                # Faulty subscribers cannot take down video capture or spam each frame.
                with self._lock:
                    self._callbacks.pop(token, None)
                LOGGER.exception("native frame subscriber disabled")
