"""Device-bound visual-target following with leased continuous input; no map required."""
from __future__ import annotations

import atexit
import math
import threading
import time
import uuid
from collections import OrderedDict
from collections.abc import Callable
from dataclasses import asdict, is_dataclass
from typing import Any

from .follow_avoidance import DepthRouteGuard, validate_config
from .follow_runtime import check_session, latest_frame
from .target_masks import parse_exclude_regions


def _number(value: Any, name: str, low: float, high: float) -> float:
    try:
        valid = type(value) in (int, float) and math.isfinite(value) and low <= value <= high
    except OverflowError:
        valid = False
    if not valid:
        raise ValueError(f"{name} 必须为 {low}..{high} 内有限数字")
    return float(value)


def parse_request(params: dict[str, Any]) -> dict[str, Any]:
    allowed = {"excludeRegions", "deviceId", "targetRoi", "joystick", "calibrated", "minScore", "ambiguityMargin", "deadzone", "maxSeconds", "avoidance", "referenceImage", "camera", "facing", "alignmentTest", "centerOnly", "continuousCenter", "forwardOnly", "routeFollow", "perceptionMapId", "keyboardMapping"}
    if not isinstance(params, dict) or set(params) - allowed:
        raise ValueError("目标跟随配置包含未知字段")
    center_only = params.get("centerOnly", False)
    if type(center_only) is not bool:
        raise ValueError("centerOnly 必须是布尔值")
    continuous = params.get("continuousCenter", False)
    if type(continuous) is not bool:
        raise ValueError("continuousCenter 必须是布尔值")
    forward_only = params.get("forwardOnly", False)
    if type(forward_only) is not bool:
        raise ValueError("forwardOnly 必须是布尔值")
    if forward_only and center_only:
        raise ValueError("forwardOnly 与 centerOnly 不能同时启用")
    if continuous and not center_only:
        raise ValueError("continuousCenter 必须配置 centerOnly=true")
    if not center_only and params.get("calibrated") is not True:
        raise ValueError("启动前必须确认 calibrated=true")
    roi = params.get("targetRoi")
    if forward_only and roi is None:
        roi = None
    else:
        if not isinstance(roi, (list, tuple)) or len(roi) != 4:
            raise ValueError("targetRoi 必须为 [x,y,width,height]")
        roi = tuple(_number(v, "targetRoi", 0, 1) for v in roi)
        x, y, w, h = roi
        if w <= 0 or h <= 0 or x + w > 1 or y + h > 1:
            raise ValueError("targetRoi 必须在画面内且非空")
    center = radius = None
    if (not center_only and params.get("keyboardMapping") is None) or "joystick" in params:
        joystick = params.get("joystick")
        if not isinstance(joystick, dict) or set(joystick) != {"center", "radius"}:
            raise ValueError("joystick 必须包含 center/radius")
        center = joystick["center"]
        if not isinstance(center, (list, tuple)) or len(center) != 2:
            raise ValueError("joystick.center 必须为 [x,y]")
        center = tuple(_number(v, "joystick.center", 0, 1) for v in center)
        radius = _number(joystick["radius"], "joystick.radius", .01, .25)
        # Radius is measured in short-screen-side units; reject obvious edge clipping.
        if any(v - radius < 0 or v + radius > 1 for v in center):
            raise ValueError("摇杆区域必须完全在画面内")
    reference = params.get("referenceImage")
    if reference is not None and (not isinstance(reference, str) or len(reference) > 20_000_000):
        raise ValueError("referenceImage 必须是有限大小的截图")
    from .target_camera import CameraConfig
    camera = CameraConfig.from_dict(params["camera"]) if params.get("camera") is not None else None
    from ..sessions.mapping_profile import parse_profile
    mapping = parse_profile(params["keyboardMapping"]) if params.get("keyboardMapping") is not None else None
    if mapping is not None and mapping["camera"] is None:
        raise ValueError("keyboardMapping 必须配置 camera")
    if mapping is not None and not center_only and not mapping["joystick"]["enabled"]:
        raise ValueError("keyboardMapping 必须启用 joystick")
    if center_only and camera is None and mapping is None:
        raise ValueError("centerOnly 必须配置 keyboardMapping 或 camera")
    heading = None
    if params.get("facing") is not None:
        from .facing import FacingConfig
        from .follow_config import roi as validate_roi
        raw = params["facing"]
        if not isinstance(raw, dict):
            raise ValueError("facing 必须是对象")
        validate_roi(raw.get("roi"))
        heading = FacingConfig.from_dict(raw)
    alignment = params.get("alignmentTest", False)
    if type(alignment) is not bool:
        raise ValueError("alignmentTest 必须是布尔值")
    if alignment and camera is None and mapping is None:
        raise ValueError("alignmentTest 必须配置 camera")
    perception_id = params.get("perceptionMapId")
    if "perceptionMapId" in params and (not isinstance(perception_id, str) or not perception_id.strip()):
        raise ValueError("perceptionMapId 必须是非空字符串")
    avoidance = params.get("avoidance")
    route_follow = None
    if params.get("routeFollow") is not None:
        from .route_follow_config import parse_route_follow
        if not forward_only:
            raise ValueError("routeFollow 只能用于 forwardOnly")
        if avoidance is None:
            raise ValueError("routeFollow 必须同时配置 avoidance")
        route_follow = parse_route_follow(params["routeFollow"])
    return {"routeFollow": route_follow, "targetRoi": roi, "center": center, "radius": radius, "referenceImage": reference,
            "camera": camera, "keyboardMapping": mapping, "facing": heading, "alignmentTest": alignment, "centerOnly": center_only, "continuousCenter": continuous, "forwardOnly": forward_only, "perceptionMapId": perception_id,
            "excludeRegions": [list(rect) for rect in parse_exclude_regions(params.get("excludeRegions", []))],
             "minScore": _number(params.get("minScore", .75), "minScore", .5, 1),
            "ambiguityMargin": _number(params.get("ambiguityMargin", .05), "ambiguityMargin", 0, 1),
            "deadzone": _number(params.get("deadzone", .08), "deadzone", 0, .45),
            "maxSeconds": min(10 if alignment or center_only else 3600,
                               _number(params.get("maxSeconds", 10 if alignment or center_only else 120), "maxSeconds", 1, 3600)),
            "avoidance": validate_config(avoidance) if avoidance is not None else None}


# How long the run may stand still before it gives up.
_BLOCKED_SECONDS = 10.0


class TargetRun:
    def __init__(self, session: Any, device_id: str, config: dict[str, Any], *,
                 tracker_factory: Callable[..., Any] | None = None,
                 direction: Callable[..., tuple[float, float]] | None = None,
                 guard_factory: Callable[..., Any] = DepthRouteGuard,
                 route_guard_factory: Callable[..., Any] | None = None,
                 clock: Callable[[], float] = time.monotonic) -> None:
        from .target_tracking import TargetTracker, target_direction

        self._role = "camera" if config.get("continuousCenter", False) else "exclusive"
        check_session(session, role=self._role)
        frame = latest_frame(session)
        self.session, self.device_id, self.config, self.clock = session, device_id, config, clock
        self.run_id = str(uuid.uuid4())
        self.owner = "manual:" + self.run_id
        reference = frame.image.copy()
        if config.get("referenceImage"):
            from ..core.image_codec import decode_frame_data_url
            reference = decode_frame_data_url(config["referenceImage"])
            if reference is None or reference.shape != frame.image.shape:
                raise ValueError("目标参考截图无效或分辨率已变化")
        self._profile = self._perception_roi = None
        if not config.get("centerOnly", False) and config.get("perceptionMapId") is not None:
            from .perception_store import load_profile
            from .roi import parse_roi
            self._profile = load_profile(config["perceptionMapId"])
            active = [item for item in self._profile["targets"] if item["id"] == self._profile["activeTargetId"]]
            if len(active) != 1 or not active[0].get("samples"):
                raise ValueError("请先保存有效的朝向感知参考")
            self._perception_roi = parse_roi(self._profile.get("roi"))
        self._pulses = self._camera_steps = 0
        self.tracker = None if config.get("forwardOnly", False) else (tracker_factory or TargetTracker)(
            reference, config["targetRoi"],
            min_score=config["minScore"],
            ambiguity_margin=config["ambiguityMargin"],
            exclude_regions=config.get("excludeRegions", []),
        )
        self.direction = direction or target_direction
        if config.get("routeFollow") is not None:
            from .route_follow import RouteFollowGuard
            self.guard = (route_guard_factory or RouteFollowGuard)(config["avoidance"], config["routeFollow"], target_id="route:" + self.run_id)
        else:
            self.guard = guard_factory(config["avoidance"]) if config["avoidance"] and not config.get("centerOnly", False) else None
        self._lock, self._input_lock = threading.RLock(), threading.RLock()
        self._config_version = 0
        self._stop = threading.Event()
        self._timer: threading.Timer | None = None
        self._held = False
        self._movement_keys: set[str] = set()
        self._avoidance: dict[str, Any] | None = None
        self._blocked_state: str | None = None
        self._active, self._state, self._error = True, "starting", None
        self._observation: dict[str, Any] | None = None
        self._heading: float | None = None
        self._start = self._last_poll = clock()
        self._end: float | None = None
        self._thread = threading.Thread(target=self._run, name="nav-target-" + self.run_id[:8], daemon=True)

    @property
    def active(self) -> bool:
        with self._lock:
            return self._active

    def start(self) -> None:
        from .input_reservation import claim, release
        claim(self.device_id, self.owner, role=self._role, navigation=self)
        try:
            self._thread.start()
        except Exception:
            release(self.device_id, self.owner)
            if self.guard:
                self.guard.close()
            raise

    def heartbeat(self) -> None:
        with self._lock:
            self._last_poll = self.clock()

    def configure(self, params: dict[str, Any]) -> dict[str, Any]:
        if not isinstance(params, dict) or set(params) - {"runId", "minScore", "ambiguityMargin", "excludeRegions"}:
            raise ValueError("目标阈值配置包含未知字段")
        if not {"minScore", "ambiguityMargin", "excludeRegions"} & set(params):
            raise ValueError("必须配置 minScore、ambiguityMargin 或 excludeRegions")
        # Validate the entire patch before changing either value.
        patch = {key: _number(params[key], key, .5 if key == "minScore" else 0, 1)
                 for key in ("minScore", "ambiguityMargin") if key in params}
        masks = ([list(rect) for rect in parse_exclude_regions(params["excludeRegions"])]
                 if "excludeRegions" in params else None)
        with self._input_lock, self._lock:
            if not self._active or self._stop.is_set():
                raise ValueError("目标跟随运行已结束")
            min_score = patch.get("minScore", self.config["minScore"])
            margin = patch.get("ambiguityMargin", self.config["ambiguityMargin"])
            regions = self.config.get("excludeRegions", []) if masks is None else masks
            self.tracker.configure(min_score=min_score, ambiguity_margin=margin, exclude_regions=regions)
            self.config.update(minScore=min_score, ambiguityMargin=margin, excludeRegions=regions)
            self._config_version += 1
            # A previously leased direction must not survive a new exclusion mask.
            self._release()
            self._last_poll = self.clock()
            return self.snapshot()

    def snapshot(self) -> dict[str, Any]:
        with self._lock:
            return {"runId": self.run_id, "state": self._state, "active": self._active,
                    "error": self._error, "observation": self._observation, "heading": self._heading,
                    "elapsedMs": int(((self._end or self.clock()) - self._start) * 1000),
                    "pulseCount": self._pulses, "cameraSteps": self._camera_steps,
                    "avoidance": self._avoidance,
                    "route": self.guard.view() if hasattr(self.guard, "view") else None,
                    "minScore": self.config["minScore"], "ambiguityMargin": self.config["ambiguityMargin"],
                    "excludeRegions": [rect.copy() for rect in self.config.get("excludeRegions", [])]}

    def _release(self) -> None:
        with self._input_lock:
            if self._timer:
                self._timer.cancel()
                self._timer = None
            self._movement_keys.clear()
            try:
                if self.config.get("keyboardMapping") is not None:
                    self.session.mapping.release(self.owner)
                self.session.realtime_input(self.owner, {"type": "release"})
            except Exception:
                # DeviceSession.stop releases physical input before transport close.
                # Like FollowRun, do not retain a reservation for a closed session;
                # an open-session failed UP must still remain owned for retry.
                if not self.session._stop.is_set():
                    raise
            self._held = False

    def stop(self) -> dict[str, Any]:
        self._stop.set()
        released = False
        try:
            self._release()
            released = True
            if not self._thread.is_alive():
                with self._lock:
                    self._active = False
        except Exception as error:
            with self._lock:
                self._state, self._error = "error", f"释放输入失败：{error}"
        if self._thread.is_alive() and self._thread is not threading.current_thread():
            self._thread.join(timeout=1)
        if not self._thread.is_alive():
            # Finalization may have retried release (or the session may have
            # disconnected) while join waited. Do not restore stale pending state.
            try:
                self._release()
                released = True
            except Exception as error:
                released = False
                with self._lock:
                    self._state, self._error = "error", f"释放输入失败：{error}"
            with self._lock:
                self._active = not released
            if not self._active:
                from .input_reservation import release
                release(self.device_id, self.owner)
        return self.snapshot()

    def _move(self, frame: Any, dx: float, dy: float, *, lease: float = .8) -> None:
        with self._input_lock:
            if self._stop.is_set():
                return
            check_session(self.session, self.owner, role=self._role)
            mapping = self.config.get("keyboardMapping")
            if mapping is not None:
                keys = mapping["joystick"]["keys"]
                desired = set()
                if dx:
                    desired.add(keys["right" if dx > 0 else "left"])
                if dy:
                    desired.add(keys["down" if dy > 0 else "up"])
                # Renew unchanged directions without synthesizing another touch.
                self.session.mapping.heartbeat(self.owner)
                for key in sorted(self._movement_keys - desired):
                    self.session.mapping.action(self.owner, mapping, key, "up", reserve=False)
                    self._movement_keys.remove(key)
                for key in sorted(desired - self._movement_keys):
                    self.session.mapping.action(self.owner, mapping, key, "down", reserve=False)
                    self._movement_keys.add(key)
                self._held = bool(desired)
                if not desired:
                    if self._timer:
                        self._timer.cancel()
                        self._timer = None
                    return
            else:
                cx, cy = self.config["center"]
                h, w = frame.image.shape[:2]
                radius = self.config["radius"] * min(h, w)
                length = max(1, math.hypot(dx, dy))
                x, y = cx + dx / length * radius / w, cy + dy / length * radius / h
                if not (0 <= x <= 1 and 0 <= y <= 1):
                    raise ValueError("摇杆移动超出画面")
                if not self._held:
                    self.session.realtime_input(self.owner, {"type": "touch", "phase": "down", "pointerId": 0, "x": cx, "y": cy})
                    self._held = True
                self.session.realtime_input(self.owner, {"type": "touch", "phase": "move", "pointerId": 0, "x": x, "y": y})
            if self._timer:
                self._timer.cancel()

            def expire() -> None:
                with self._input_lock:
                    if self._timer is timer:
                        try:
                            self._release()
                        except Exception:
                            self._stop.set()
            timer = threading.Timer(lease, expire)
            timer.daemon = True
            self._timer = timer
            timer.start()

    def _steer(self, frame: Any, dx: float, dy: float, now: float,
               blocked_since: float | None) -> tuple[bool, float | None]:
        """Apply depth arbitration to a wanted direction and drive the keys.

        Returns (finished, blocked_since). The caller must hold no other lock than
        _input_lock-compatible ones; the state/report are published for the UI.
        """
        from .target_avoidance_report import blocked_message, report
        state, guarded = "following", None
        if self.guard:
            guarded = self.guard.evaluate(frame, dx, dy)
            dx, dy, state = guarded.dx, guarded.dy, guarded.state
        # Tracker/inference may have stalled; never act on its expired frame.
        if time.time() - frame.ts > .8 or self.clock() - self._last_poll > .8:
            self._release()
            self._state, self._error = "stale", "目标画面或心跳已过期"
            return True, blocked_since
        with self._lock:
            self._state = state
            if guarded is not None:
                self._avoidance = report(guarded)
        if dx or dy:
            self._move(frame, dx, dy)
            return False, None
        if self.config.get("keyboardMapping") is not None:
            self._move(frame, 0, 0)
        else:
            self._release()
        # A different cause restarts the clock: model loading is not an obstacle.
        if blocked_since is None or state != self._blocked_state:
            blocked_since = now
        self._blocked_state = state
        # A guard that loads several models on its first frame declares a longer grace for
        # "no result yet"; a measured obstacle or a missing route keeps the normal limit.
        limit = getattr(self.guard, "warmup_seconds", _BLOCKED_SECONDS) if state == "awaiting_depth" else _BLOCKED_SECONDS
        if now - blocked_since >= limit:
            with self._lock:
                self._state = "blocked"
                self._error = blocked_message(guarded, limit) if guarded else f"已停止前进超过{limit:.0f}秒"
            return True, blocked_since
        return False, blocked_since

    def _run(self) -> None:
        previous, blocked_since = None, None
        camera_error: float | None = None
        camera_attempts = camera_episode_steps = 0
        center_only = self.config.get("centerOnly", False)
        continuous = self.config.get("continuousCenter", False)
        alignment = self.config.get("alignmentTest", False) or center_only
        verifying = False
        try:
            while not self._stop.is_set():
                now = self.clock()
                if now - self._last_poll > .8:
                    self._state, self._error = "stopped", "界面心跳超时"
                    break
                if not continuous and now - self._start >= min(self.config["maxSeconds"], 10 if alignment or center_only else 3600):
                    self._state = "timeout"
                    break
                check_session(self.session, self.owner, role=self._role)
                frame = latest_frame(self.session)
                if previous is not None and frame.index <= previous:
                    self._stop.wait(.03)
                    continue
                previous = frame.index
                heading_config = None if center_only else self.config.get("facing")
                if self._profile is not None:
                    from .raw_arrow_matcher import observe
                    from .roi import crop_roi
                    result = observe(crop_roi(frame.image, self._perception_roi), self._profile)
                    selected = result.get("selected")
                    if result.get("status") != "matched" or not selected:
                        self._heading = None
                        raise ValueError("朝向感知丢失或不明确")
                    self._heading = _number(selected.get("angle"), "heading", 0, 360) % 360
                elif heading_config is not None:
                    from .facing import detect_facing
                    from .roi import crop_roi
                    observed_heading = detect_facing(crop_roi(frame.image, heading_config.roi), heading_config)
                    if observed_heading is None:
                        self._heading = None
                        raise ValueError("朝向感知丢失，已停止目标跟随")
                    self._heading = observed_heading.angle
                if self.config.get("forwardOnly", False):
                    with self._input_lock:
                        with self._lock:
                            self._error = None
                        done, blocked_since = self._steer(frame, 0, -1, now, blocked_since)
                    if done:
                        break
                    self._stop.wait(.03)
                    continue
                with self._lock:
                    config_version = self._config_version
                    regions = [rect.copy() for rect in self.config.get("excludeRegions", [])]
                matched = self.tracker.match(frame.image)
                observation = asdict(matched) if is_dataclass(matched) else (dict(matched) if isinstance(matched, dict) else vars(matched).copy())
                observation.setdefault("excludeRegions", regions)
                observation.update(frameIndex=frame.index, frameWidth=frame.image.shape[1],
                                   frameHeight=frame.image.shape[0], frameTs=frame.ts)
                # Serialize configuration commits with all steering decisions. A match
                # (or a slow guard) from an older generation may never issue input.
                with self._input_lock:
                    if config_version != self._config_version:
                        camera_error, camera_attempts, camera_episode_steps = None, 0, 0
                        verifying = False
                        continue
                    with self._lock:
                        self._observation = observation
                    if observation.get("found") is not True:
                        from .target_messages import target_lost_message
                        reason = observation.get("reason")
                        self._release()
                        if continuous and reason in ("low_confidence", "ambiguous", "masked"):
                            # Uncertain frames are diagnostic only. Never steer from a
                            # candidate; a later, fresh found=true observation may resume.
                            camera_error, camera_attempts, camera_episode_steps = None, 0, 0
                            verifying = False
                            with self._lock:
                                self._state = "ambiguous" if reason == "ambiguous" else "searching"
                                self._error = target_lost_message(reason)
                            self._stop.wait(.03)
                            continue
                        self._state, self._error = "lost", target_lost_message(reason)
                        break
                    with self._lock:
                        self._error = None
                    x = _number(observation.get("x"), "target.x", 0, 1)
                    camera = self.config.get("camera")
                    mapping = self.config.get("keyboardMapping")
                    if alignment:
                        if time.time() - frame.ts > .8 or self.clock() - self._last_poll > .8:
                            self._state, self._error = "stale", "目标画面或心跳已过期"
                            break
                        if not continuous and self.clock() - self._start + .15 >= min(10, self.config["maxSeconds"]):
                            self._state = "timeout"
                            break
                    if (camera is not None or mapping is not None) and abs(x - .5) > .08 + 1e-12:
                        verifying = False
                        if alignment and (camera_episode_steps if continuous else self._camera_steps) >= 24:
                            raise ValueError("视角校正次数已达上限")
                        if camera_error is not None and abs(x - .5) >= camera_error - .005:
                            camera_attempts += 1
                        else:
                            camera_attempts = 0
                        if camera_attempts >= 3:
                            raise ValueError("视角校正无进展，请检查视角区域或横向反转")
                        camera_error = abs(x - .5)
                        self._release()
                        from .target_camera import camera_drag
                        with self._input_lock:
                            check_session(self.session, self.owner, role=self._role)
                            if time.time() - frame.ts > .8:
                                raise ValueError("视角画面已过期")
                            self._camera_steps += 1
                            camera_episode_steps += 1
                            if mapping is not None:
                                # Same physical key and direction as manual mapping; never
                                # synthesize a second geometry/sign convention for targets.
                                key = mapping["camera"]["keys"]["right" if x > .5 else "left"]
                                if not self._stop.is_set():
                                    try:
                                        self.session.mapping.action(self.owner, mapping, key, "down", reserve=False)
                                        self._stop.wait(.08)
                                    finally:
                                        self.session.mapping.release(self.owner)
                            else:
                                camera_drag(self.session, self.owner, camera, x, self._stop)
                        if self.guard:
                            self.guard.invalidate()
                        after = getattr(self.session, "_latest_frame", None)
                        if after is not None:
                            previous = after.index
                        self._state = "centering"
                        continue
                    camera_error, camera_attempts = None, 0
                    if center_only:
                        if continuous:
                            camera_episode_steps = 0
                            self._state = "centered"
                            self._stop.wait(.03)
                            continue
                        self._state = "aligned"
                        break
                    if alignment:
                        if verifying:
                            self._state = "aligned"
                            break
                        if self._pulses >= 8:
                            raise ValueError("前进测试脉冲次数已达上限")
                        self._pulses += 1
                        self._state = "pulsing"
                        try:
                            self._move(frame, 0, -1, lease=.15)
                            self._stop.wait(.15)
                        finally:
                            self._release()
                        # Never verify using a frame captured before joystick release.
                        previous = latest_frame(self.session).index
                        verifying = True
                        self._state = "verifying"
                        continue
                    dx, dy = (0, -1) if camera is not None or mapping is not None else self.direction(x, deadzone=self.config["deadzone"])
                    if not all(math.isfinite(v) for v in (dx, dy)):
                        raise ValueError("目标方向无效")
                    done, blocked_since = self._steer(frame, dx, dy, now, blocked_since)
                    if done:
                        break
                    self._stop.wait(.03)
        except Exception as error:
            self._state, self._error = "error", str(error)
        finally:
            released = False
            try:
                self._release()
                released = True
            except Exception as error:
                self._state, self._error = "error", f"释放输入失败：{error}"
            with self._lock:
                if self._stop.is_set() and self._state not in ("lost", "error", "timeout", "blocked", "stale"):
                    self._state = "stopped"
                self._active, self._end = not released, self.clock()
            if released:
                from .input_reservation import release
                release(self.device_id, self.owner)
            if self.guard:
                self.guard.close()


class TargetManager:
    def __init__(self, **options: Any) -> None:
        self._runs: OrderedDict[str, TargetRun] = OrderedDict()
        self._lock = threading.Lock()
        self._options = options
        atexit.register(self.shutdown)

    def start(self, session: Any, device_id: str, params: dict[str, Any]) -> dict[str, Any]:
        config = parse_request(params)
        with self._lock:
            if any(run.active and run.device_id == device_id for run in self._runs.values()):
                raise ValueError("该设备已有目标跟随运行")
            run = TargetRun(session, device_id, config, **self._options)
            self._runs[run.run_id] = run
            try:
                run.start()
            except Exception:
                self._runs.pop(run.run_id, None)
                if run.guard:
                    run.guard.close()
                raise
            terminals = [key for key, item in self._runs.items() if not item.active]
            for key in terminals[:-32]:
                self._runs.pop(key)
            return run.snapshot()

    def get(self, run_id: str) -> TargetRun:
        with self._lock:
            run = self._runs.get(run_id)
        if run is None:
            raise ValueError("目标跟随运行不存在")
        return run

    def shutdown(self) -> None:
        with self._lock:
            runs = list(self._runs.values())
        for run in runs:
            run.stop()
