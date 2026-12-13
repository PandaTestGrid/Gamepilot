"""Read-only asynchronous depth arbitration for route vectors; never owns input."""
from __future__ import annotations

import base64
import math
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

import cv2

from ..core import depth_avoidance, depth_worker
from ..core.frame import Frame


def validate_config(value: Any) -> dict[str, Any]:
    if not isinstance(value, dict) or set(value) - {"backend", "config"}:
        raise ValueError("avoidance 必须包含 backend/config 配置")
    backend = value.get("backend", "cpu")
    if backend not in ("cpu", "gpu", "auto"):
        raise ValueError("avoidance.backend 必须是 cpu/gpu/auto")
    return {"backend": backend, "config": depth_avoidance.validate_config(value.get("config", {}))}


MAX_DEPTH_AGE = .8  # seconds; stale depth must never drive motion


@dataclass(frozen=True)
class GuardResult:
    dx: float
    dy: float
    analysis: dict[str, Any] | None
    state: str
    # Seconds between frame capture and its depth result; None until a result exists.
    latency: float | None = None


class DepthRouteGuard:
    """One persistent daemon, one inference, one latest-only pending frame.

    Frame timestamps and clock use epoch seconds (Frame.ts / time.time).
    close never waits for an inference or closes the shared global depth worker.
    """

    def __init__(self, config: dict[str, Any], *, estimator: Callable[..., dict[str, Any]] | None = None,
                 clock: Callable[[], float] = time.time) -> None:
        self.config = validate_config(config)
        self._estimate = estimator or depth_worker.estimate_isolated
        self._clock = clock
        self._condition = threading.Condition()
        self._closed = False
        self._pending: Frame | None = None
        self._latest: tuple[float, dict[str, Any]] | None = None
        self._latency: float | None = None
        self._error: Exception | None = None
        self._submitted = float("-inf")
        self._epoch = 0
        self._thread = threading.Thread(target=self._run, name="route-depth-guard", daemon=True)
        self._thread.start()

    def invalidate(self) -> None:
        """Camera movement changes view geometry; discard even in-flight old-view results."""
        with self._condition:
            self._epoch += 1
            self._latest = None
            self._pending = None

    def close(self) -> None:
        with self._condition:
            self._closed = True
            self._pending = None
            self._latest = None
            self._error = None
            self._condition.notify_all()

    def _run(self) -> None:
        while True:
            with self._condition:
                self._condition.wait_for(lambda: self._closed or self._pending is not None)
                if self._closed:
                    return
                frame, self._pending = self._pending, None
                epoch = self._epoch
            assert frame is not None
            try:
                if self._clock() - frame.ts > MAX_DEPTH_AGE:
                    continue  # already too old to ever be usable
                ok, encoded = cv2.imencode(".jpg", frame.image, [cv2.IMWRITE_JPEG_QUALITY, 85])
                if not ok:
                    raise ValueError("深度画面编码失败")
                result = self._estimate("data:image/jpeg;base64," + base64.b64encode(encoded).decode("ascii"), input_size=280,
                                        max_width=256, output_format="png", backend=self.config["backend"],
                                        avoidance=self.config["config"])
                analysis = result.get("avoidance")
                if not isinstance(analysis, dict):
                    raise ValueError("深度未返回避障分析")
                with self._condition:
                    if not self._closed and epoch == self._epoch:
                        self._latest = (frame.ts, analysis)
                        self._latency = self._clock() - frame.ts
                        self._condition.notify_all()
            except depth_worker.DepthBusyError:
                # Contention with another depth user is transient: drop this frame, the
                # next one is retried. It must not poison the guard for the whole run.
                continue
            except Exception as error:
                with self._condition:
                    if not self._closed and epoch == self._epoch:
                        self._error = error
                        self._condition.notify_all()

    def evaluate(self, frame: Frame, dx: float, dy: float) -> GuardResult:
        if not all(math.isfinite(v) for v in (dx, dy, frame.ts)):
            raise ValueError("导航向量/画面时间无效")
        now = self._clock()
        with self._condition:
            if self._closed:
                return GuardResult(0, 0, None, "closed")
            if self._error is not None:
                raise self._error
            if frame.ts > self._submitted and 0 <= now - frame.ts <= .8:
                self._submitted = frame.ts
                self._pending = Frame(frame.image.copy(), frame.size, ts=frame.ts, index=frame.index)
                self._condition.notify()
            latest, latency = self._latest, self._latency
        if latest is None:
            return GuardResult(0, 0, None, "awaiting_depth")
        ts, analysis = latest
        if not 0 <= now - ts <= MAX_DEPTH_AGE or not 0 <= now - frame.ts <= MAX_DEPTH_AGE:
            return GuardResult(0, 0, analysis, "stale_depth", latency)
        result = self._arbitrate(dx, dy, analysis)
        return GuardResult(result.dx, result.dy, result.analysis, result.state, latency)

    def _arbitrate(self, dx: float, dy: float, a: dict[str, Any]) -> GuardResult:
        cfg = self.config["config"]

        def clear(name: str) -> bool:
            s = a.get(name)
            if not isinstance(s, dict):
                return False
            values = (s.get("validRatio"), s.get("blockedRatio"), s.get("distance"))
            return all(isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v) for v in values) and values[0] >= cfg["minValidRatio"] and 0 <= values[1] < cfg["obstacleRatio"]

        def stopped(state: str = "blocked") -> GuardResult:
            return GuardResult(0, 0, a, state)

        magnitude = math.hypot(dx, dy)
        if magnitude == 0:
            return stopped("idle")
        if dy > 0:
            return stopped("rear_unobserved")
        if dy == 0:
            return GuardResult(dx, 0, a, "route") if clear("left" if dx < 0 else "right") else stopped()
        decision = a.get("decision")
        if decision == "forward":
            if not clear("center") or (dx != 0 and not clear("left" if dx < 0 else "right")):
                return stopped()
            return GuardResult(dx, dy, a, "route")
        if decision not in ("left", "right", "lateral_left", "lateral_right"):
            return stopped()
        side = "left" if decision in ("left", "lateral_left") else "right"
        if not clear(side):
            return stopped()
        sign = -1 if side == "left" else 1
        if decision.startswith("lateral_"):
            return GuardResult(sign * magnitude, 0, a, "avoiding")
        if not clear("center"):
            return stopped()
        return GuardResult(sign * magnitude / math.sqrt(2), -magnitude / math.sqrt(2), a, "avoiding")
