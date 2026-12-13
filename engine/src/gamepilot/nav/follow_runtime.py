"""Fail-closed indexed-frame navigation runtime; never sends input via a controller."""
from __future__ import annotations

import atexit
import math
import threading
import time
import uuid
from collections import OrderedDict
from collections.abc import Callable
from typing import Any

from . import facing, tracking
from .follow_config import Request, parse_request
from .follow_logic import Follower
from .roi import crop_roi

INTERVAL = .2
STALE_SECONDS = .8


def latest_frame(session: Any, wall_clock: Callable[[], float] = time.time) -> Any:
    frame = getattr(session, "_latest_frame", None)
    if frame is None or type(getattr(frame, "index", None)) is not int or frame.index < 0 or getattr(frame, "image", None) is None:
        raise ValueError("设备没有带 index 的实时帧")
    ts = getattr(frame, "ts", None)
    now = wall_clock()
    if type(ts) not in (int, float) or not math.isfinite(ts) or ts > now + .1 or now - ts > STALE_SECONDS:
        raise ValueError("设备画面已过期")
    return frame


def check_session(session: Any, owner: str | None = None, *, role: str = "exclusive") -> None:
    if getattr(session.controller, "channel", None) != "scrcpy":
        raise ValueError("自动寻路仅支持 scrcpy Android 实时输入")
    if session._stop.is_set():
        raise ValueError("设备会话已关闭")
    if session.running or any(getattr(getattr(session, name, None), "active", False) for name in ("policy", "jev")):
        raise ValueError("设备有其他自动工作流运行")
    from .input_reservation import allowed_owners
    allowed = allowed_owners(session.device_id, owner, role=role) if role != "exclusive" else set()
    with session._input_lock:
        owners = {key[0] for key in (*session._realtime_touches, *session._realtime_keys)}
        if session._legacy_manual_touch or owners - {owner} - allowed or (session._manual_touch and not owners):
            raise ValueError("设备有其他手动输入 owner")


class FollowRun:
    def __init__(self, session: Any, device_id: str, image: Any, request: Request, *,
                 tracker: Callable[..., Any] = tracking.track, detector: Callable[..., Any] = facing.detect_facing,
                 clock: Callable[[], float] = time.monotonic, wall_clock: Callable[[], float] = time.time,
                 safety_guard: Callable[[], None] | None = None,
                 motion_guard: Callable[[tuple[float, float], tuple[float, float]], None] | None = None,
                 _delegation: Any = None) -> None:
        self.run_id = str(uuid.uuid4())
        self.owner = _delegation.owner if _delegation is not None else "manual:" + self.run_id
        self._delegation = _delegation
        self.device_id, self.session, self.image, self.request = device_id, session, image, request
        self.tracker, self.detector, self.clock, self.wall_clock = tracker, detector, clock, wall_clock
        self.safety_guard, self.motion_guard = safety_guard, motion_guard
        from .follow_avoidance import DepthRouteGuard

        self.depth_guard = DepthRouteGuard(request.avoidance, clock=wall_clock) if request.avoidance else None
        self._avoidance: dict[str, Any] | None = None
        self._avoidance_state: str | None = None
        self.follower = Follower(request.route, request.follow)
        self._lock = threading.RLock()
        self._pulse_lock = threading.Lock()
        self._wake = threading.Event()
        self._stop = threading.Event()
        self._thread = threading.Thread(target=self._run, name="nav-follow-" + self.run_id[:8], daemon=True)
        self._start = clock()
        self._last_poll = self._start
        self._end: float | None = None
        self._last_index: int | None = None
        self._last_new = self._start
        self._state, self._error = "starting", None
        self._pose: dict[str, float] | None = None
        self._target, self._distance = 0, None
        self._paused, self._active = False, True
        self._held = False
        self._hold_timer: threading.Timer | None = None
        self._release_pending = False
        self._size: tuple[int, int] | None = None
        self.on_complete: Callable[[], None] | None = None

    def _check_session(self) -> None:
        if self._delegation is None:
            check_session(self.session, self.owner)
        else:
            self._delegation.check()

    def _input(self, event: dict[str, Any]) -> None:
        if self._delegation is None:
            self.session.realtime_input(self.owner, event)
        else:
            self._delegation.send(event)

    @property
    def active(self) -> bool:
        with self._lock:
            return self._active

    def heartbeat(self) -> None:
        """RPC polling renews a short lease; a vanished UI must not leave inputs running."""
        with self._lock:
            self._last_poll = self.clock()

    def snapshot(self) -> dict[str, Any]:
        with self._lock:
            return {"runId": self.run_id, "state": self._state, "error": self._error,
                    "pose": dict(self._pose) if self._pose else None, "targetIndex": self._target,
                    "distance": self._distance, "elapsedMs": int(((self._end or self.clock()) - self._start) * 1000),
                    "active": self._active, "releasePending": self._release_pending,
                    "avoidance": self._avoidance, "avoidanceState": self._avoidance_state}

    def _observe(self, frame: Any) -> Any:
        found = self.tracker(self.image, frame.image, self.request.tracking)
        if found is None or not all(math.isfinite(v) for v in (found.x, found.y, found.score)):
            raise ValueError("定位丢失")
        with self._lock:
            self._pose = {"x": float(found.x), "y": float(found.y), "score": float(found.score)}
        return found

    def start(self) -> None:
        if self.safety_guard is not None:
            self.safety_guard()
        self._check_session()
        frame = latest_frame(self.session, self.wall_clock)
        began = self.clock()
        found = self._observe(frame)  # Preflight is deliberately input-free.
        if self.clock() - began > STALE_SECONDS or self.wall_clock() - frame.ts > STALE_SECONDS:
            raise ValueError("初始定位耗时过长，画面已过期")
        if math.hypot(found.x - self.request.route[0][0], found.y - self.request.route[0][1]) > max(50, self.request.follow.tolerance * 3):
            raise ValueError("当前位置距离路线起点过远")
        self._size = tuple(frame.image.shape[:2])
        h, w = self._size
        r = self.request.radius * min(w, h)
        cx, cy = self.request.center
        if not (r / w <= cx <= 1 - r / w and r / h <= cy <= 1 - r / h):
            raise ValueError("摇杆半径超出设备画面")
        self._check_session()
        self._last_index, self._last_new = frame.index, self.clock()
        # Do not drive from preflight snapshot: wait for a new indexed frame.
        self._state = "running"
        from .input_reservation import claim
        claim(self.device_id, self.owner, navigation=self)
        try:
            self._thread.start()
        except Exception:
            from .input_reservation import release
            release(self.device_id, self.owner)
            if self.depth_guard is not None:
                self.depth_guard.close()
            raise

    def stop(self) -> dict[str, Any]:
        self._stop.set()
        self._wake.set()
        if self._thread.ident is not None:
            self._thread.join(timeout=3)
            if self._thread.is_alive():
                raise RuntimeError("寻路线程尚未完成安全释放")
        # A failed UP remains owned by the session. Explicit stop retries it even
        # after the worker has reached a terminal state.
        if not self.session._stop.is_set():
            try:
                self._release()
            except Exception as error:
                with self._lock:
                    self._release_pending, self._active = True, True
                    self._state, self._error = "error", f"释放输入失败：{error}"
                raise
        with self._lock:
            self._release_pending, self._active = False, False
        from .input_reservation import release
        release(self.device_id, self.owner)
        if self.on_complete is not None:
            self.on_complete()
        return self.snapshot()

    def set_paused(self, paused: bool) -> dict[str, Any]:
        self.heartbeat()
        with self._lock:
            if not self._active or self._release_pending:
                raise ValueError("寻路已结束或等待释放输入，请停止重试")
            if self._paused != paused:
                self._paused = paused
                (self.follower.pause if paused else self.follower.resume)(self.clock())
                self._state = "paused" if paused else "running"
        self._wake.set()
        # Pulse lock is held until UP completes; pause acknowledgement means released.
        with self._pulse_lock:
            if paused:
                self._release()
        return self.snapshot()

    def _release(self) -> None:
        if self._hold_timer is not None:
            self._hold_timer.cancel()
            self._hold_timer = None
        self._input({"type": "release"})
        self._held = False

    def _pulse(self, dx: float, dy: float) -> None:
        with self._pulse_lock:
            with self._lock:
                if self._paused or self._stop.is_set():
                    return
            self._check_session()
            if self.safety_guard is not None:
                self.safety_guard()
            h, w = self._size
            radius = self.request.radius * min(w, h)
            cx, cy = self.request.center
            length = max(1.0, math.hypot(dx, dy))
            x, y = cx + dx / length * radius / w, cy + dy / length * radius / h
            def touch(phase: str, tx: float, ty: float) -> None:
                self._input({"type": "touch", "phase": phase, "pointerId": 0, "x": tx, "y": ty})
            try:
                if not self._held:
                    touch("down", cx, cy)
                    self._held = True
                self._check_session()
                touch("move", x, y)
                if self.depth_guard is not None:
                    if self._hold_timer is not None:
                        self._hold_timer.cancel()
                    def expire() -> None:
                        with self._pulse_lock:
                            if self._hold_timer is timer:
                                try:
                                    self._release()
                                except Exception:
                                    self._stop.set()
                    timer = threading.Timer(STALE_SECONDS, expire)
                    timer.daemon = True
                    self._hold_timer = timer
                    timer.start()
                # Wait in short slices so disconnect/foreign owner also interrupts a pulse.
                until = self.clock() + INTERVAL
                while self.clock() < until and not self._stop.is_set():
                    with self._lock:
                        if self._paused:
                            break
                    self._check_session()
                    if self._wake.wait(min(.02, max(0, until - self.clock()))):
                        break
                if self.depth_guard is None:
                    touch("up", x, y)
            finally:
                if self.depth_guard is None or self._paused or self._stop.is_set():
                    self._release()

    def _run(self) -> None:
        try:
            while not self._stop.is_set():
                self._wake.clear()
                self._check_session()
                if self.clock() - self._last_poll > 2:
                    self._state, self._error = "stopped", "客户端心跳超时，已安全停止"
                    break
                frame = latest_frame(self.session, self.wall_clock)
                now = self.clock()
                if now - self._last_new > STALE_SECONDS:
                    self._state, self._error = "stale", "超过 0.8 秒没有新帧"
                    break
                if tuple(frame.image.shape[:2]) != self._size:
                    raise ValueError("设备分辨率变化")
                if frame.index <= self._last_index:
                    self._wake.wait(.02)
                    continue
                self._last_index, self._last_new = frame.index, now
                with self._lock:
                    paused = self._paused
                if paused:
                    self._wake.wait(.02)
                    continue
                began = self.clock()
                previous = self._pose
                found = self._observe(frame)
                if previous is not None and math.hypot(found.x - previous["x"], found.y - previous["y"]) > max(60, self.request.follow.tolerance * 4):
                    self._state, self._error = "lost", "定位发生不安全跳变"
                    break
                # Stay close to the currently committed segment, not an unrelated
                # later branch which happens to cross nearby on a looped route.
                target = min(self._target, len(self.request.route) - 1)
                ax, ay = self.request.route[max(0, target - 1)]
                bx, by = self.request.route[target]
                vx, vy = bx - ax, by - ay
                fraction = max(0.0, min(1.0, ((found.x - ax) * vx + (found.y - ay) * vy) / max(1e-12, vx * vx + vy * vy)))
                if math.hypot(found.x - ax - fraction * vx, found.y - ay - fraction * vy) > max(60, self.request.follow.tolerance * 4):
                    self._state, self._error = "lost", "当前位置偏离当前路线"
                    break
                angle = None
                if self.request.facing is not None:
                    crop = crop_roi(frame.image, self.request.facing.roi)
                    detected = self.detector(crop, self.request.facing) if crop is not None else None
                    if detected is None:
                        self._state, self._error = "lost", "相机朝向检测丢失"
                        break
                    angle = detected.angle
                if self.clock() - began > STALE_SECONDS or self.wall_clock() - frame.ts > STALE_SECONDS:
                    self._state, self._error = "stale", "定位画面已过期"
                    break
                with self._lock:
                    if self._paused or self._stop.is_set():
                        continue
                    command = self.follower.step((found.x, found.y), angle, now)
                    self._target, self._distance = command.targetIndex, command.distance
                    self._state, self._error = command.state, command.error
                if command.state not in ("running", "following"):
                    break
                if not all(math.isfinite(v) for v in (command.dx, command.dy)):
                    raise ValueError("无效移动方向")
                if command.dx or command.dy:
                    # Follower clamps lookahead to this waypoint (not a later
                    # segment). Guard in native map coordinates, before camera
                    # rotation/directionOffset and before any touch is sent.
                    if self.motion_guard is not None:
                        self.motion_guard((found.x, found.y), self.request.route[command.targetIndex])
                    if self.clock() - began > STALE_SECONDS or self.wall_clock() - frame.ts > STALE_SECONDS:
                        raise ValueError("移动安全检查耗时过长，定位画面已过期")
                    dx, dy = command.dx, command.dy
                    if self.depth_guard is not None:
                        guarded = self.depth_guard.evaluate(frame, dx, dy)
                        with self._lock:
                            self._avoidance, self._avoidance_state = guarded.analysis, guarded.state
                        dx, dy = guarded.dx, guarded.dy
                        if not (dx or dy):
                            self._release()
                            self._wake.wait(.05)
                            continue
                    self._pulse(dx, dy)
                    # A frame captured during a hold is not a post-release observation.
                    after = getattr(self.session, "_latest_frame", None)
                    if after is not None and type(getattr(after, "index", None)) is int:
                        self._last_index = max(self._last_index, after.index)
                else:
                    self._wake.wait(INTERVAL)
        except Exception as error:
            self._state = "lost" if "定位丢失" in str(error) else ("stale" if "过期" in str(error) else "error")
            self._error = str(error)
        finally:
            if self.depth_guard is not None:
                self.depth_guard.close()
            try:
                self._release()
            except Exception as error:
                # Session disconnect itself releases tracked owners before transport close.
                if not self.session._stop.is_set():
                    self._state, self._error = "error", f"释放输入失败：{error}"
                    self._release_pending = True
            with self._lock:
                if self._stop.is_set() and self._state in ("starting", "running", "following", "paused"):
                    self._state = "stopped"
                self._active, self._end = self._release_pending, self.clock()
            if not self._release_pending:
                from .input_reservation import release
                release(self.device_id, self.owner)
                if self.on_complete is not None:
                    self.on_complete()


class FollowManager:
    def __init__(self, **runtime_options: Any) -> None:
        self._runs: OrderedDict[str, FollowRun] = OrderedDict()
        self._lock = threading.Lock()
        self._options = runtime_options
        atexit.register(self.shutdown)

    def start(self, session: Any, device_id: str, image: Any, params: dict[str, Any], *,
              safety_guard: Callable[[], None] | None = None,
              motion_guard: Callable[[tuple[float, float], tuple[float, float]], None] | None = None) -> dict[str, Any]:
        height, width = image.shape[:2]
        request = parse_request(params, width, height)
        with self._lock:
            if any(run.device_id == device_id and run.active for run in self._runs.values()):
                raise ValueError("该设备已有寻路运行")
            options = {**self._options}
            if safety_guard is not None:
                options["safety_guard"] = safety_guard
            if motion_guard is not None:
                options["motion_guard"] = motion_guard
            run = FollowRun(session, device_id, image, request, **options)
            run.on_complete = self._prune
            try:
                run.start()
            except Exception:
                if run.depth_guard is not None:
                    run.depth_guard.close()
                raise
            self._runs[run.run_id] = run
            terminals = [key for key, value in self._runs.items() if not value.active]
            for key in terminals[:-32]:
                self._runs.pop(key)
            return run.snapshot()

    def _prune(self) -> None:
        with self._lock:
            terminals = [key for key, run in self._runs.items() if not run.active]
            for key in terminals[:-32]:
                self._runs.pop(key)

    def get(self, run_id: str) -> FollowRun:
        with self._lock:
            run = self._runs.get(run_id)
        if run is None:
            raise ValueError("寻路运行不存在")
        return run

    def shutdown(self) -> None:
        with self._lock:
            runs = list(self._runs.values())
        for run in runs:
            run.stop()
