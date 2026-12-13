"""Bounded map-heading experiment: reveal facing with forward, then correct camera."""
from __future__ import annotations

import atexit
import math
import threading
import time
import uuid
from collections import OrderedDict
from typing import Any

from . import raw_arrow_matcher, tracking
from .follow_runtime import check_session, latest_frame
from .input_reservation import claim, release
from .roi import crop_roi, parse_roi
from .target_camera import CameraConfig, camera_drag
from .target_runtime import _number

LEASE = .8
MAX_PULSES = 24


def parse_request(params: dict[str, Any], image: Any) -> dict[str, Any]:
    allowed = {"deviceId", "mapId", "target", "joystick", "camera", "maxSeconds"}
    if not isinstance(params, dict) or set(params) - allowed:
        raise ValueError("alignment 配置包含未知字段")
    target = params.get("target")
    if not isinstance(target, (list, tuple)) or len(target) != 2:
        raise ValueError("target 必须为地图像素 [x,y]")
    h, w = image.shape[:2]
    target = (_number(target[0], "target.x", 0, w - 1), _number(target[1], "target.y", 0, h - 1))
    joystick = params.get("joystick")
    if not isinstance(joystick, dict) or set(joystick) != {"center", "radius"}:
        raise ValueError("joystick 必须包含 center/radius")
    center = joystick["center"]
    if not isinstance(center, (list, tuple)) or len(center) != 2:
        raise ValueError("joystick.center 必须为 [x,y]")
    return {"target": target, "center": tuple(_number(v, "joystick.center", 0, 1) for v in center),
            "radius": _number(joystick["radius"], "joystick.radius", .01, .25),
            "camera": CameraConfig.from_dict(params.get("camera")),
            "maxSeconds": _number(params.get("maxSeconds", 10), "maxSeconds", .2, 10)}


class AlignmentRun:
    def __init__(self, session: Any, device_id: str, map_id: str, image: Any,
                 minimap_roi: Any, profile: dict[str, Any], config: dict[str, Any], *,
                 tracker: Any = tracking.track, observer: Any = raw_arrow_matcher.observe,
                 clock: Any = time.monotonic) -> None:
        self.session, self.device_id, self.map_id = session, device_id, map_id
        self.image, self.profile, self.config = image, profile, config
        self.tracking = tracking.TrackingConfig(roi=parse_roi(minimap_roi))
        self.perception_roi = parse_roi(profile.get("roi"))
        active = next((item for item in profile["targets"] if item["id"] == profile["activeTargetId"]), None)
        if not active or not active["samples"]:
            raise ValueError("请先保存有效的朝向感知参考")
        self.tracker, self.observer, self.clock = tracker, observer, clock
        self.run_id = str(uuid.uuid4())
        self.owner = "manual:" + self.run_id
        self._lock = threading.RLock()
        self._input_lock = threading.RLock()
        self._stop = threading.Event()
        self._done = threading.Event()
        self._start = self._last_poll = clock()
        self._end = None
        self._active, self._release_pending = True, False
        self._state, self._error = "starting", None
        self._pose = self._heading = self._bearing = self._angle_error = None
        self._pulses = 0
        self._size = None
        self._thread = threading.Thread(target=self._run, name="nav-alignment-" + self.run_id[:8], daemon=True)
        self._watchdog = threading.Thread(target=self._watch, name="nav-alignment-lease", daemon=True)

    @property
    def active(self) -> bool:
        return self._active

    def heartbeat(self) -> None:
        with self._lock:
            self._last_poll = self.clock()

    def snapshot(self) -> dict[str, Any]:
        with self._lock:
            return {"runId": self.run_id, "mapId": self.map_id, "state": self._state,
                    "active": self._active, "error": self._error, "pose": self._pose,
                    "heading": self._heading, "targetBearing": self._bearing, "angleError": self._angle_error,
                    "pulseCount": self._pulses, "releasePending": self._release_pending,
                    "elapsedMs": int(((self._end or self.clock()) - self._start) * 1000)}

    def _check(self) -> None:
        if self._stop.is_set():
            raise InterruptedError("对齐已停止")
        if self.clock() - self._last_poll >= LEASE:
            raise TimeoutError("客户端心跳超时")
        if self.clock() - self._start >= self.config["maxSeconds"]:
            raise TimeoutError("对齐测试时间已到")
        check_session(self.session, self.owner)

    def _release(self) -> None:
        with self._input_lock:
            self.session.realtime_input(self.owner, {"type": "release"})
            self._release_pending = False

    def _finish(self) -> None:
        try:
            self._release()
        except Exception as error:
            if not self.session._stop.is_set():
                self._release_pending = True
                self._state, self._error = "error", f"释放输入失败：{error}"
        self._active = self._release_pending
        self._end = self.clock()
        if not self._release_pending:
            release(self.device_id, self.owner)

    def start(self) -> None:
        check_session(self.session)
        frame = latest_frame(self.session)
        self._size = tuple(frame.image.shape[:2])
        h, w = self._size
        cx, cy = self.config["center"]
        radius = self.config["radius"] * min(h, w)
        if not (radius / w <= cx <= 1 - radius / w and radius / h <= cy <= 1 - radius / h):
            raise ValueError("摇杆半径超出设备画面")
        # Initial localization is input-free. Facing may become visible only after forward.
        self._observe(frame, heading=False)
        self._check()
        latest_frame(self.session)
        claim(self.device_id, self.owner, navigation=self)
        try:
            self._watchdog.start()
            self._thread.start()
        except Exception:
            self._stop.set()
            self._done.set()
            self._finish()
            raise

    def stop(self) -> dict[str, Any]:
        self._stop.set()
        try:
            self._release()
        except Exception as error:
            self._release_pending = True
            self._state, self._error = "error", f"释放输入失败：{error}"
        if self._thread.ident is not None and self._thread is not threading.current_thread():
            self._thread.join(timeout=LEASE)
        if not self._thread.is_alive():
            if self._state == "starting":
                self._state = "stopped"
            self._finish()
        return self.snapshot()

    def _watch(self) -> None:
        # Independent of slow localization: a missing UI/deadline always lifts input.
        while not self._done.wait(.02):
            try:
                self._check()
            except Exception as error:
                if not self._stop.is_set():
                    self._state = "timeout" if isinstance(error, TimeoutError) else "error"
                    self._error = str(error)
                self._stop.set()
                try:
                    self._release()
                except Exception:
                    self._release_pending = True
                return

    def _observe(self, frame: Any, *, heading: bool = True) -> None:
        self._check()
        if tuple(frame.image.shape[:2]) != self._size:
            raise ValueError("设备分辨率变化")
        found = self.tracker(self.image, frame.image, self.tracking)
        if found is None or not all(math.isfinite(v) for v in (found.x, found.y, found.score)):
            raise ValueError("定位丢失")
        if self._pose and math.hypot(found.x - self._pose["x"], found.y - self._pose["y"]) > 60:
            raise ValueError("定位发生不安全跳变")
        if not (0 <= found.x < self.image.shape[1] and 0 <= found.y < self.image.shape[0]):
            raise ValueError("定位超出地图")
        self._pose = {"x": float(found.x), "y": float(found.y), "score": float(found.score)}
        if heading:
            result = self.observer(crop_roi(frame.image, self.perception_roi), self.profile)
            selected = result.get("selected")
            if result.get("status") != "matched" or not selected:
                raise ValueError("朝向感知丢失或不明确")
            self._heading = _number(selected.get("angle"), "heading", 0, 360) % 360
        self._check()
        if time.time() - frame.ts > LEASE:
            raise ValueError("定位画面已过期")

    def _fresh(self, previous: int) -> Any:
        began = self.clock()
        while True:
            self._check()
            frame = latest_frame(self.session)
            if frame.index > previous:
                return frame
            if self.clock() - began >= LEASE:
                raise ValueError("超过0.8秒没有新帧")
            self._stop.wait(.01)

    def _pulse(self, frame: Any, camera_x: float | None = None) -> int:
        with self._input_lock:
            self._check()
            if self._pulses >= MAX_PULSES:
                raise TimeoutError("对齐脉冲次数已达上限")
            if time.time() - frame.ts > LEASE:
                raise ValueError("输入画面已过期")
            self._pulses += 1
            try:
                if camera_x is not None:
                    self._state = "correcting"
                    camera_drag(self.session, self.owner, self.config["camera"], camera_x, self._stop)
                else:
                    self._state = "revealing"
                    cx, cy = self.config["center"]
                    h, w = self._size
                    y = cy - self.config["radius"] * min(h, w) / h
                    for phase, ty in (("down", cy), ("move", y)):
                        self._check()
                        self.session.realtime_input(self.owner, {"type": "touch", "phase": phase,
                                                                "pointerId": 0, "x": cx, "y": ty})
                    self._stop.wait(.15)
            finally:
                self._release()
            # Exclude frames captured during either gesture, even if inference was slow.
            return latest_frame(self.session).index

    def _run(self) -> None:
        try:
            frame = latest_frame(self.session)
            previous = self._pulse(frame)
            failures, old_error = 0, None
            while True:
                frame = self._fresh(previous)
                self._observe(frame)
                dx, dy = self.config["target"][0] - self._pose["x"], self.config["target"][1] - self._pose["y"]
                if math.hypot(dx, dy) < 2:
                    self._state = "at_target"
                    break
                self._bearing = math.degrees(math.atan2(dx, -dy)) % 360
                error = (self._bearing - self._heading + 180) % 360 - 180
                self._angle_error = error
                if abs(error) <= 12:
                    self._state = "aligned"
                    break
                failures = failures + 1 if old_error is not None and abs(error) >= old_error - 2 else 0
                if failures >= 3:
                    raise ValueError("视角校正无进展，请检查视角映射或横向反转")
                old_error = abs(error)
                camera_x = .5 + math.copysign(max(.09, abs(error) / 360), error)
                previous = self._pulse(frame, camera_x)
                frame = self._fresh(previous)
                # Camera motion invalidates position; re-localize before forward.
                self._observe(frame, heading=False)
                previous = self._pulse(frame)
        except InterruptedError:
            if self._state not in ("error", "timeout"):
                self._state = "stopped"
        except Exception as error:
            self._state = "timeout" if isinstance(error, TimeoutError) else "error"
            self._error = str(error)
        finally:
            self._stop.set()
            self._done.set()
            self._finish()


class AlignmentManager:
    def __init__(self, **options: Any) -> None:
        self._runs: OrderedDict[str, AlignmentRun] = OrderedDict()
        self._lock = threading.Lock()
        self._options = options
        atexit.register(self.shutdown)

    def start(self, session: Any, device_id: str, map_id: str, image: Any,
              minimap_roi: Any, profile: dict[str, Any], params: dict[str, Any]) -> dict[str, Any]:
        config = parse_request(params, image)
        with self._lock:
            if any(run.active and run.device_id == device_id for run in self._runs.values()):
                raise ValueError("该设备已有方向对齐运行")
            run = AlignmentRun(session, device_id, map_id, image, minimap_roi, profile, config, **self._options)
            run.start()
            self._runs[run.run_id] = run
            terminals = [key for key, item in self._runs.items() if not item.active]
            for key in terminals[:-32]:
                self._runs.pop(key)
            return run.snapshot()

    def get(self, run_id: str) -> AlignmentRun:
        with self._lock:
            run = self._runs.get(run_id)
        if run is None:
            raise ValueError("方向对齐运行不存在")
        return run

    def shutdown(self) -> None:
        with self._lock:
            runs = list(self._runs.values())
        for run in runs:
            run.stop()
