"""Runtime for "walk the route I can see": depth + segmentation -> route -> keys.

The route is planned by the same code the preview shows (`route_frame.plan_frame`), and that
planner already refuses cells the depth avoidance calls a near obstacle, so there is no second,
coarser veto that could disagree with the drawn route. Interface matches DepthRouteGuard
(evaluate/invalidate/close) so TargetRun steers through it unchanged. Latest-frame-only: a frame
older than MAX_DEPTH_AGE when its result lands is never acted on.
"""
from __future__ import annotations

import threading
import time
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from typing import Any

from ..core.depth_worker import DepthBusyError
from ..core.frame import Frame
from ..core.segmentation import SegmentationBusyError
from .follow_avoidance import MAX_DEPTH_AGE, GuardResult, validate_config
from .route_follow_sensors import Sense, make_sense
from .route_frame import Plan, Planned, plan_frame, route_view
from .route_steering import RouteSteering

# Last frame's goal is only a hint for the planner's row hysteresis; it expires quickly
# because a goal from an old view means nothing.
GOAL_MEMORY_SECONDS = 1.5
# Upper bound on how often a frame is taken. Segmentation + depth on a shared GPU/CPU are
# the heaviest thing in the app; a fast GPU must not spin at the stream frame rate. Measured
# start-to-start, so a slow model gets no extra wait on top of its own latency.
MIN_PLAN_INTERVAL = 0.1
_TRANSIENT = (DepthBusyError, SegmentationBusyError)


@dataclass(frozen=True)
class _Latest:
    ts: float
    done: float
    planned: Planned
    cycle_ms: float | None  # since the previous plan finished: 1000 / cycle_ms = plans per second


class RouteFollowGuard:
    # Depth and segmentation models both load on the first frame.
    warmup_seconds = 60.0

    def __init__(self, avoidance: dict[str, Any], route: dict[str, Any], *, target_id: str,
                 sense: Sense | None = None, plan: Plan | None = None,
                 clock: Callable[[], float] = time.time) -> None:
        self.config = validate_config(avoidance)
        self._route = route
        self._clock = clock
        self._plan = plan
        self._pool = ThreadPoolExecutor(max_workers=2, thread_name_prefix="route-sense")
        self._sense = sense or make_sense(self._pool, backend=self.config["backend"], avoidance=self.config["config"],
                                          segmentation=route["segmentation"], target_id=target_id)
        self._steering = RouteSteering()
        self._condition = threading.Condition()
        self._closed = False
        self._pending: Frame | None = None
        self._latest: _Latest | None = None
        self._error: Exception | None = None
        self._submitted = float("-inf")
        # One frame in flight at a time: a frame is only copied and queued when the worker
        # is idle, never once per stream frame while it is still busy with the last one.
        self._busy = False
        self._next_at = float("-inf")
        self._last_done: float | None = None
        self._epoch = 0
        self._goal: tuple[tuple[float, float], float] | None = None
        self._command: tuple[float, float] = (0.0, 0.0)
        self._control: dict[str, Any] | None = None
        self._thread = threading.Thread(target=self._run, name="route-follow", daemon=True)
        self._thread.start()

    def invalidate(self) -> None:
        with self._condition:
            self._epoch += 1
            self._latest = None
            if self._pending is not None:
                self._pending = None
                self._busy = False  # a queued frame no worker will ever take
            self._goal = None
        self._steering.reset()

    def close(self) -> None:
        with self._condition:
            self._closed = True
            self._pending = self._latest = self._error = None
            self._condition.notify_all()
        self._pool.shutdown(wait=False, cancel_futures=True)

    def _previous_goal(self) -> tuple[float, float] | None:
        goal = self._goal
        return goal[0] if goal and self._clock() - goal[1] <= GOAL_MEMORY_SECONDS else None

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
                    continue  # already too old to ever be acted on
                planned = plan_frame(frame.image, sense=self._sense, plan=self._plan, route=self._route,
                                     avoidance=self.config, previous_goal=self._previous_goal())
                with self._condition:
                    if not self._closed and epoch == self._epoch:
                        done = self._clock()
                        cycle = None if self._last_done is None else (done - self._last_done) * 1000
                        self._last_done = done
                        self._latest = _Latest(frame.ts, done, planned, cycle)
                        route = planned.route
                        self._goal = (route.goal, done) if route.status == "ok" and route.goal else None
                        self._condition.notify_all()
            except _TRANSIENT:
                continue  # contention with the preview panes: drop this frame, try the next
            except Exception as error:
                with self._condition:
                    if not self._closed and epoch == self._epoch:
                        self._error = error
                        self._condition.notify_all()
            finally:
                with self._condition:
                    self._busy = False

    def _decide(self, latest: _Latest, frame: Frame, now: float) -> GuardResult:
        latency = latest.done - latest.ts
        analysis = dict(latest.planned.sensed.analysis)
        if not 0 <= now - latest.ts <= MAX_DEPTH_AGE or not 0 <= now - frame.ts <= MAX_DEPTH_AGE:
            return GuardResult(0, 0, analysis, "stale_depth", latency)
        route = latest.planned.route
        analysis["routeReason"] = route.reason
        if route.status != "ok" or len(route.points) < 2:
            self._steering.reset()
            return GuardResult(0, 0, {**analysis, "decision": "stop", "reason": "no_route"}, "no_route", latency)
        height, width = latest.planned.sensed.rgba.shape[:2]
        wanted = self._steering.direction(route.points, width / height)
        return GuardResult(wanted[0], wanted[1], {**analysis, "decision": "route", "reason": "route_ok"}, "route", latency)

    def evaluate(self, frame: Frame, dx: float, dy: float) -> GuardResult:
        """`dx, dy` (the caller's wish) are ignored: the route decides the direction."""
        now = self._clock()
        with self._condition:
            if self._closed:
                return GuardResult(0, 0, None, "closed")
            if self._error is not None:
                raise self._error
            if (not self._busy and now >= self._next_at and frame.ts > self._submitted
                    and 0 <= now - frame.ts <= MAX_DEPTH_AGE):
                self._submitted = frame.ts
                self._busy = True
                self._next_at = now + MIN_PLAN_INTERVAL
                image = frame.image.copy()
                self._pending = Frame(image, (image.shape[1], image.shape[0]), ts=frame.ts, index=frame.index)
                self._condition.notify()
            latest = self._latest
        result = GuardResult(0, 0, None, "awaiting_depth") if latest is None else self._decide(latest, frame, now)
        analysis = result.analysis or {}
        with self._condition:
            self._command = (result.dx, result.dy)
            self._control = {"state": result.state, "reason": analysis.get("reason"),
                             "routeReason": analysis.get("routeReason"),
                             "latencyMs": None if result.latency is None else round(result.latency * 1000)}
        return result

    def view(self) -> dict[str, Any] | None:
        """What the UI draws: the route that is actually being followed, and why it is or is not moving."""
        with self._condition:
            latest, command, control = self._latest, self._command, self._control
        if latest is None:
            return None
        return route_view(latest.planned, command=command, age_ms=max(0, round((self._clock() - latest.ts) * 1000)),
                          latency_ms=round((latest.done - latest.ts) * 1000), cycle_ms=latest.cycle_ms, control=control)
