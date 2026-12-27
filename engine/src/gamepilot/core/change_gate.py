"""画面变化门控：画面没变就不把整帧送给模型（定时心跳兜底）。

参考 Freefall 的 capture/gate.py：灰度缩到 96×60，平均绝对差 ≥ 1.5 才算变化；
连续无变化时每 2 秒仍放行一帧，避免上层完全收不到画面。
"""

from __future__ import annotations

from collections.abc import Callable

import cv2
import numpy as np


class ChangeGate:
    def __init__(
        self,
        *,
        width: int = 96,
        height: int = 60,
        threshold: float = 1.5,
        heartbeat_s: float = 2.0,
        clock: Callable[[], float] | None = None,
    ) -> None:
        self._width = max(1, int(width))
        self._height = max(1, int(height))
        self._threshold = float(threshold)
        self._heartbeat_s = float(heartbeat_s)
        if clock is None:
            import time

            clock = time.monotonic
        self._clock = clock
        self._last: np.ndarray | None = None
        self._last_sent: float | None = None

    def reset(self) -> None:
        self._last = None
        self._last_sent = None

    def _sample(self, image: np.ndarray) -> np.ndarray:
        gray = image
        if image.ndim == 3:
            gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
        small = cv2.resize(
            gray, (self._width, self._height), interpolation=cv2.INTER_AREA
        )
        return small.astype(np.int16)

    def should_send(self, image: np.ndarray, now: float | None = None) -> bool:
        if image is None or image.size == 0:
            return False
        ts = self._clock() if now is None else float(now)
        sample = self._sample(image)
        if self._last is None:
            changed = True
        else:
            diff = float(np.mean(np.abs(sample - self._last)))
            changed = diff >= self._threshold
        heartbeat = self._last_sent is None or ts - self._last_sent >= self._heartbeat_s
        if not changed and not heartbeat:
            return False
        self._last = sample
        self._last_sent = ts
        return True
