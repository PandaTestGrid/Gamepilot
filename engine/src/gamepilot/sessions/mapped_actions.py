"""Owner-scoped mapped touches, with engine camera ticks and independent leases.

All callbacks and releases serialize on one lock: a cancelled tick can never
recreate a contact after release. Actual touch ownership stays in InputService.
"""
from __future__ import annotations

import contextlib
import math
import threading
import time
from dataclasses import dataclass, field
from typing import Any

from .input import validate_realtime_input
from .mapping_profile import CAMERA_KEYS, VECTORS, key_name, parse_profile


class CameraMappingBusyError(ValueError):
    """A manual camera DOWN was rejected without changing held input."""

    message = "镜头正由目标监控自动校正，停止监控后可手动控制"

    def __init__(self) -> None:
        super().__init__(self.message)


@dataclass
class Hold:
    profile: dict[str, Any]
    deadline: float
    reserved: bool
    keys: set[str] = field(default_factory=set)
    contacts: dict[int, tuple[float, float]] = field(default_factory=dict)
    buttons: dict[str, int] = field(default_factory=dict)
    releasing: bool = False


class _MappedReservation:
    """Owner-and-hold authenticated manual takeover; no registry force clearing."""

    def __init__(self, actions: MappedActions, owner: str, hold: Hold) -> None:
        self.actions, self.owner, self.hold = actions, owner, hold

    @property
    def active(self) -> bool:
        with self.actions._lock:
            return self.actions._holds.get(self.owner) is self.hold

    def stop(self) -> dict[str, Any]:
        with self.actions._lock:
            if self.actions._holds.get(self.owner) is self.hold:
                try:
                    self.actions.release(self.owner)
                except Exception as error:
                    raise RuntimeError(f"按键映射尚未安全释放：{error}") from error
            return {"active": self.active}


class MappedActions:
    def __init__(self, session: Any, *, clock: Any = time.monotonic) -> None:
        self.session, self.clock = session, clock
        self._lock = threading.RLock()
        self._holds: dict[str, Hold] = {}
        self._timer: threading.Timer | None = None
        self._closed = False

    def _touch(self, owner: str, hold: Hold, slot: int, phase: str, x: float, y: float) -> None:
        # Track before I/O so failures can always be released using session ownership.
        hold.contacts[slot] = (x, y)
        self.session.realtime_input(owner, {"type": "touch", "phase": phase, "pointerId": slot, "x": x, "y": y})
        if phase == "up":
            hold.contacts.pop(slot, None)

    def _up(self, owner: str, hold: Hold, slot: int) -> None:
        if slot in hold.contacts:
            self._touch(owner, hold, slot, "up", *hold.contacts[slot])

    def action(self, owner: str, profile: Any, key: Any, phase: Any, *, reserve: bool = True) -> None:
        validate_realtime_input(owner, {"type": "release"})
        profile, key = parse_profile(profile), key_name(key)
        if phase not in ("down", "up"):
            raise ValueError("phase 必须为 down/up")
        with self._lock:
            if self._closed or self.session._stop.is_set():
                raise RuntimeError("会话已关闭")
            hold = self._holds.get(owner)
            if hold is not None and (hold.releasing or self.clock() >= hold.deadline):
                self.release(owner)
                hold = None
            if hold is not None and hold.profile != profile:
                raise ValueError("按键保持期间不能更换 profile，请先 mapping.release")
            camera = profile["camera"]
            camera_keys = set(camera["keys"].values()) if camera else set()
            if phase == "down" and reserve:
                from ..nav.follow_runtime import check_session
                from ..nav.input_reservation import CameraReservationBusyError, claim
                role = "exclusive" if camera_keys.intersection((hold.keys if hold else set()) | {key}) else "mapped"
                # Camera contacts are allowed during preflight only: the exclusive
                # claim below atomically decides whether the camera is available.
                # Keep rejection outside the input-mutating cleanup block.
                camera_down = key in camera_keys
                check_session(self.session, owner, role="mapped" if camera_down else role)
                candidate = hold or Hold(profile, self.clock() + .8, reserve)
                try:
                    claim(self.session.device_id, owner, role=role,
                          navigation=_MappedReservation(self, owner, candidate))
                except CameraReservationBusyError as error:
                    if camera_down:
                        raise CameraMappingBusyError() from error
                    raise
            if hold is None:
                if phase == "up":
                    return
                hold = candidate if reserve else Hold(profile, self.clock() + .8, reserve)
                self._holds[owner] = hold
            try:
                camera = profile["camera"]
                camera_keys = set(camera["keys"].values()) if camera else set()
                movement = dict((value, VECTORS[name]) for name, value in profile["joystick"]["keys"].items())
                if not camera:
                    movement.update({value: VECTORS[name] for name, value in CAMERA_KEYS.items()})
                movement = {key: vector for key, vector in movement.items() if key not in camera_keys}
                if not profile["joystick"]["enabled"]:
                    movement.clear()
                button = next((item for item in profile["buttons"] if item["key"] == key), None)
                if key not in camera_keys and key not in movement and button is None:
                    raise ValueError("按键未配置映射")
                hold.deadline = self.clock() + .8
                if phase == "down":
                    if key in hold.keys:
                        return
                    hold.keys.add(key)
                else:
                    hold.keys.discard(key)
                if key in camera_keys:
                    if not hold.keys.intersection(camera_keys):
                        self._up(owner, hold, 9)
                elif key in movement:
                    dx = sum(movement.get(item, (0, 0))[0] for item in hold.keys)
                    dy = sum(movement.get(item, (0, 0))[1] for item in hold.keys)
                    length = math.hypot(dx, dy)
                    if not length:
                        self._up(owner, hold, 0)
                    else:
                        stick = profile["joystick"]
                        cx, cy, radius = stick["centerX"], stick["centerY"], stick["radius"]
                        if 0 not in hold.contacts:
                            self._touch(owner, hold, 0, "down", cx, cy)
                        self._touch(owner, hold, 0, "move", min(1, max(0, cx + dx / length * radius)),
                                    min(1, max(0, cy + dy / length * radius)))
                elif phase == "up":
                    slot = hold.buttons.pop(key, None)
                    if slot is not None:
                        self._up(owner, hold, slot)
                else:
                    slot = next((slot for slot in range(1, 9 if camera else 10) if slot not in hold.contacts), None)
                    if slot is None:
                        raise ValueError("键盘映射触点不足")
                    hold.buttons[key] = slot
                    self._touch(owner, hold, slot, "down", button["x"], button["y"])
                if not hold.keys:
                    self.release(owner)
                else:
                    if hold.reserved and phase == "up" and not hold.keys.intersection(camera_keys):
                        from ..nav.input_reservation import claim
                        claim(self.session.device_id, owner, role="mapped")
                    self._schedule()
            except Exception:
                with contextlib.suppress(Exception):
                    self.release(owner)
                raise

    def heartbeat(self, owner: str) -> None:
        validate_realtime_input(owner, {"type": "release"})
        with self._lock:
            hold = self._holds.get(owner)
            if hold is not None:
                if self.clock() >= hold.deadline:
                    self.release(owner)
                else:
                    hold.deadline = self.clock() + .8

    def release(self, owner: str) -> None:
        validate_realtime_input(owner, {"type": "release"})
        with self._lock:
            hold = self._holds.get(owner)
            if hold is None:
                return
            # Invalidate logical state even when UP fails; no timer may send DOWN.
            hold.releasing = True
            hold.keys.clear()
            if self.session._stop.is_set():
                # DeviceSession marks stopped before mapping.close(). New input
                # stays forbidden, but tracked owner-specific UP must still finish
                # before transport close and before dropping the reservation.
                inputs = self.session._inputs
                with self.session._input_lock:
                    inputs._release_owner(owner, inputs._ios_input or self.session.controller)
            else:
                self.session.realtime_input(owner, {"type": "release"})
            self._holds.pop(owner, None)
            if hold.reserved:
                from ..nav.input_reservation import release
                release(self.session.device_id, owner)
            if not self._holds and self._timer:
                self._timer.cancel()
                self._timer = None

    def release_all(self) -> None:
        with self._lock:
            errors = []
            for owner in list(self._holds):
                try:
                    self.release(owner)
                except Exception as error:
                    errors.append(error)
            if errors:
                raise errors[0]

    def close(self) -> None:
        with self._lock:
            self._closed = True
            if self._timer:
                self._timer.cancel()
                self._timer = None
            for owner, hold in list(self._holds.items()):
                hold.keys.clear()
                # release() removes ownership only after confirmed UP. Retain failed
                # holds/reservations so manual takeover can retry, never force clear.
                with contextlib.suppress(Exception):
                    self.release(owner)

    def _schedule(self) -> None:
        if self._timer is None and self._holds and not self._closed:
            timer = threading.Timer(.04, lambda: self._tick(timer))
            timer.daemon = True
            self._timer = timer
            timer.start()

    def _tick(self, timer: threading.Timer) -> None:
        with self._lock:
            if self._timer is not timer or self._closed:
                return
            self._timer = None
            for owner, hold in list(self._holds.items()):
                try:
                    if hold.releasing or self.session._stop.is_set() or self.clock() >= hold.deadline:
                        self.release(owner)
                        continue
                    camera = hold.profile["camera"]
                    if camera is None:
                        continue
                    directions = {key: VECTORS[name] for name, key in camera["keys"].items()}
                    dx = sum(directions.get(key, (0, 0))[0] for key in hold.keys)
                    dy = sum(directions.get(key, (0, 0))[1] for key in hold.keys)
                    length = math.hypot(dx, dy)
                    if not length:
                        continue
                    cx, cy = camera["centerX"], camera["centerY"]
                    if 9 not in hold.contacts:
                        self._touch(owner, hold, 9, "down", cx, cy)
                    px, py = hold.contacts[9]
                    step = .01 * camera["sensitivity"] / 100
                    x, y = px + dx / length * step, py + dy / length * step
                    if math.hypot(x - cx, y - cy) >= .5 or min(x, y) < .05 or max(x, y) > .95:
                        self._up(owner, hold, 9)
                        self._touch(owner, hold, 9, "down", cx, cy)
                    else:
                        self._touch(owner, hold, 9, "move", x, y)
                except Exception:
                    hold.keys.clear()
                    with contextlib.suppress(Exception):
                        self.release(owner)
            self._schedule()
