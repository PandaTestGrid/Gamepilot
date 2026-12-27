"""InputService: extracted session responsibility; shared state belongs to DeviceSession."""

from __future__ import annotations

import contextlib
import threading
import time
from collections.abc import Iterator
from typing import TYPE_CHECKING, Any

from ..core.bezier_trajectory import ActionDeferredError
from ..core.flow.flow_engine import FlowEngine
from .agent_input import (
    AgentInputBridge,
    AgentInputTakenOverError,
    is_agent_owner,
    validate_agent_owner,
    validate_manual_owner,
)
from .input_validation import validate_realtime_input

if TYPE_CHECKING:
    from .device import DeviceSession


class InputService:
    def __init__(self, session: DeviceSession) -> None:
        self.session = session
        self._ios_input: Any = None
        self._policy_navigation: dict[str, Any] = {}
        self._agents = AgentInputBridge(
            session,
            self._automatic_engines,
            lambda owner, controller: self._release_owner(owner, controller),
        )

    def acquire_agent(self, owner: str, pointer_session: str | None = None) -> None:
        self._agents.acquire(owner, pointer_session)

    def cancel_agent(self, owner: str) -> None:
        self._agents.cancel(owner)

    def held_keys(self, owner: str, op: str, keys: list[str]) -> list[str]:
        return self._agents.held_keys(owner, op, keys)

    def active_agent_event(self, owner: str) -> threading.Event:
        return self._agents.active_event(owner)

    def end_agent_pointer(self, owner: str) -> None:
        self._agents.end_pointer(owner)

    def take_over_pointer(self) -> None:
        self._agents.take_over_pointer()

    def release_agent(self, owner: str) -> None:
        self._agents.release(owner, self._ios_input or self.session.controller)

    def has_active_agent_input(self) -> bool:
        return self._agents.has_active()

    def _refresh_manual_gate(self) -> None:
        self.session._manual_touch = bool(
            self.session._legacy_manual_touch
            or any(token.revoked for token in self._policy_navigation.values())
            or any(
                not is_agent_owner(owner)
                and (owner not in self._policy_navigation or not self._policy_navigation[owner].valid())
                for owner, _ in (*self.session._realtime_touches, *self.session._realtime_keys)
            )
        )

    def _pause_scheduled(self, engines: list[FlowEngine]) -> None:
        self.session._manual_touch = True
        for engine in engines:
            if engine.result == "running" and engine.uses_scheduled_touches:
                engine.pause_execution()

    def _realtime_controller(self, kind: str = "touch") -> Any:
        controller = self.session.controller
        if str(getattr(controller, "scheme", "")).lower() == "ios":
            from .ios_realtime_input import IosRealtimeTouch

            if kind not in ("touch", "release"):
                raise RuntimeError("iOS 实时回放仅支持触摸，不支持 Android 原生键盘事件")
            if self._ios_input is None or self._ios_input.controller is not controller:
                self._ios_input = IosRealtimeTouch(controller)
            return self._ios_input
        if str(getattr(controller, "scheme", "")).lower() != "android":
            raise RuntimeError("device.input 仅支持 Android scrcpy 控制通道；当前平台不支持")
        methods = ("touch_down", "touch_move", "touch_up", "key_event", "scroll", "realtime_text")
        if (
            getattr(controller, "channel", "") != "scrcpy"
            or getattr(controller, "max_touch_points", 0) < 10
            or not all(callable(getattr(controller, name, None)) for name in methods)
        ):
            raise RuntimeError("Android scrcpy 实时输入能力不可用，请重连；不支持 ADB fallback")
        return controller

    def _release_owner(self, owner: str, controller: Any) -> None:
        """Attempt every UP; retain uncertain holds so a later release can retry."""
        errors: list[Exception] = []
        for identity, slot in list(self.session._realtime_touches.items()):
            if identity[0] != owner:
                continue
            try:
                controller.touch_up(pointer_id=slot, owner=owner)
            except Exception as error:
                errors.append(error)
            else:
                del self.session._realtime_touches[identity]
        for identity, metastate in list(self.session._realtime_keys.items()):
            if identity[0] != owner:
                continue
            if any(item != identity and item[1] == identity[1] for item in self.session._realtime_keys):
                del self.session._realtime_keys[identity]
                continue
            try:
                controller.key_event("up", identity[1], metastate=metastate)
            except Exception as error:
                errors.append(error)
            else:
                del self.session._realtime_keys[identity]
        self._refresh_manual_gate()
        if errors:
            raise errors[0]

    def release_realtime(self) -> None:
        """Release all manual holds without a capability check; failed UPs remain retryable."""
        taken_over = self._agents.begin_manual()
        try:
            with self.session._input_lock:
                errors: list[Exception] = []
                owners = {
                    owner
                    for owner, _ in (*self.session._realtime_touches, *self.session._realtime_keys)
                    if not is_agent_owner(owner)
                }
                for owner in owners:
                    try:
                        self._release_owner(owner, self._ios_input or self.session.controller)
                    except Exception as error:
                        errors.append(error)
                try:
                    self._agents.release_owners(taken_over, self.session.controller)
                except Exception as error:
                    errors.append(error)
                if self.session._legacy_manual_touch:
                    try:
                        x, y = self.session._touch_from or (0.0, 0.0)
                        self.session.controller.touch("up", x, y)  # type: ignore[attr-defined]
                    except Exception as error:
                        errors.append(error)
                    else:
                        self.session._legacy_manual_touch = False
                self._refresh_manual_gate()
                if errors:
                    raise errors[0]
        finally:
            self._agents.end_manual()
            self._agents.announce(taken_over)

    def realtime_input(self, owner: str, event: dict[str, Any]) -> None:
        if owner in self._policy_navigation:
            raise ValueError("策略导航 owner 不接受公共输入")
        self._dispatch_realtime(owner, event)

    def _dispatch_realtime(self, owner: str, event: dict[str, Any], *, delegation: Any = None) -> None:
        owner, event = validate_realtime_input(owner, event)
        kind = event["type"]
        phase = event.get("phase")
        agent = delegation is None and is_agent_owner(owner)
        manual_intent = delegation is None and not agent and (
            kind in ("scroll", "text") or phase == "down"
        )
        agent_event = None
        if agent:
            try:
                agent_event = self._agents.ensure(owner)
            except AgentInputTakenOverError:
                # Manual takeover already released this owner. Retain idempotent
                # cleanup so late UP/release from the cancelled plan is harmless.
                if kind == "release" or phase == "up":
                    return
                raise
        if not manual_intent:
            self._dispatch_realtime_validated(
                owner,
                event,
                delegation=delegation,
                agent_event=agent_event,
            )
            return
        taken_over = self._agents.begin_manual()
        try:
            self._dispatch_realtime_validated(
                owner,
                event,
                delegation=delegation,
                taken_over=taken_over,
            )
        finally:
            self._agents.end_manual()
            self._agents.announce(taken_over)

    def _dispatch_realtime_validated(
        self,
        owner: str,
        event: dict[str, Any],
        *,
        delegation: Any,
        agent_event: Any = None,
        taken_over: tuple[str, ...] = (),
    ) -> None:
        from ..nav.input_reservation import check

        if delegation is not None and self._policy_navigation.get(owner) is not delegation:
            raise ValueError("无效策略导航输入授权")
        kind = event["type"]
        phase = event.get("phase")
        manual_intent = delegation is None and not is_agent_owner(owner) and (
            kind in ("scroll", "text") or phase == "down"
        )
        if manual_intent:
            from ..nav.manual_takeover import takeover

            takeover(self.session.device_id, owner)
        # 真正的"手动按下/滚动/输入"要抢占策略；release/up 只是收尾，不能误停策略。
        if manual_intent:
            self._takeover_from_policy()
        engines = self._automatic_engines()  # Snapshot before taking input lock: never invert locks.
        with self.session._input_lock:
            if self.session._stop.is_set():
                raise RuntimeError("会话已关闭")
            if taken_over:
                self._agents.release_owners(
                    taken_over, self._ios_input or self.session.controller
                )
            if agent_event is not None and agent_event.is_set():
                raise AgentInputTakenOverError("用户已接管设备控制，请先停止本次 AI 操作")
            if agent_event is not None and self._agents.manual_gate_held():
                raise ActionDeferredError("用户正在操作设备，AI 不抢占输入")
            if delegation is not None and kind != "release" and phase != "up":
                delegation.check(input_locked=True)
            # A competing reservation may have arrived after the early check.
            # UP/release must remain available to finish existing holds.
            if kind in ("scroll", "text") or phase == "down" or (kind == "touch" and phase == "move"):
                check(self.session.device_id, owner)
            try:
                controller = self._realtime_controller(event["type"])
            except Exception:
                with contextlib.suppress(Exception):
                    self._release_owner(owner, self._ios_input or self.session.controller)
                raise
            kind = event["type"]
            if self.session._legacy_manual_touch and kind != "release":
                raise ActionDeferredError("legacy 手动手势进行中，请先释放 device.touch")
            identity = (owner, event.get("pointerId", event.get("keycode", 0)))
            phase = event.get("phase")
            slot = self.session._realtime_touches.get(identity)
            if kind == "touch":
                if phase == "down" and slot is not None:
                    raise ValueError("pointerId 已按下")
                if phase != "down" and slot is None:
                    raise ValueError("pointerId 尚未按下或不属于当前 owner")
                if phase == "down":
                    limit = controller.max_touch_points
                    free = set(range(1, limit + 1)) - set(self.session._realtime_touches.values())
                    if not free:
                        raise ValueError(f"实时触点已达上限 {limit}")
                    slot = min(free)
            if kind == "key":
                if phase == "up" and identity not in self.session._realtime_keys:
                    raise ValueError("keycode 尚未按下或不属于当前 owner")
                if phase == "down" and identity in self.session._realtime_keys and not event.get("repeat", 0):
                    raise ValueError("keycode 已按下；重复 down 需要 repeat > 0")
            try:
                if kind == "release":
                    self._release_owner(owner, controller)
                    return
                if delegation is None and not is_agent_owner(owner) and not self.session._manual_touch:
                    self._pause_scheduled(engines)
                if kind == "touch":
                    if phase == "down":
                        assert slot is not None
                        # Track before I/O: a failed write may still have reached Android.
                        self.session._realtime_touches[identity] = slot
                        controller.touch_down(event["x"], event["y"], pointer_id=slot, owner=owner)
                    elif phase == "move":
                        controller.touch_move(event["x"], event["y"], pointer_id=slot, owner=owner)
                    else:
                        # UP carries final coordinates; scrcpy remembers only its last MOVE.
                        controller.touch_move(event["x"], event["y"], pointer_id=slot, owner=owner)
                        controller.touch_up(pointer_id=slot, owner=owner)
                        del self.session._realtime_touches[identity]
                elif kind == "key":
                    held = any(keycode == identity[1] for _, keycode in self.session._realtime_keys)
                    if phase == "down":
                        self.session._realtime_keys[identity] = event.get("metastate", 0)
                        if not held or event.get("repeat", 0):
                            controller.key_event(
                                "down", event["keycode"], event.get("repeat", 0), event.get("metastate", 0)
                            )
                    else:
                        metastate = self.session._realtime_keys[identity]
                        if not any(item != identity and item[1] == identity[1] for item in self.session._realtime_keys):
                            controller.key_event(
                                "up", event["keycode"], event.get("repeat", 0), event.get("metastate", metastate)
                            )
                        del self.session._realtime_keys[identity]
                elif kind == "scroll":
                    controller.scroll(
                        event["x"], event["y"], event["hscroll"], event["vscroll"], event.get("buttons", 0)
                    )
                elif kind == "text":
                    controller.realtime_text(event["text"])
            except Exception:
                # Only unwind this runtime; other owners may still be holding movement.
                # Failed UPs stay tracked for an owner-specific or global release retry.
                with contextlib.suppress(Exception):
                    self._release_owner(owner, controller)
                raise
            finally:
                self._refresh_manual_gate()

    @contextlib.contextmanager
    def _automatic_input(self) -> Iterator[None]:
        with self.session._input_lock:
            if self.session._manual_touch or self._agents.any_active():
                raise ActionDeferredError("手动手势进行中，请稍后执行")
            yield

    def _takeover_from_policy(self, reason: str = "手动输入接管") -> None:
        """手动输入优先：在拿 `_input_lock` **之前**停掉策略。

        不能持着 `_input_lock` 调 `stop()`：策略 worker 可能正阻塞在这把锁上，stop 会
        join 它 → 死锁。所以本方法必须在所有 manual 入口的最前面、且尚未持锁时调用。
        release / up 之类"收尾"事件不要调它（不该因为松手把策略停掉）。
        """
        policy = self.session.policy
        if not policy.active:
            return
        policy.request_stop()
        policy.stop(reason=reason)
        if policy.active:
            # 收尾 join 超时（gate blocked）：旧 worker 可能还占着输入/设备，不能抢输入。
            error = policy.status().get("error") or "策略未能安全停止（设备输入可能未释放）"
            raise RuntimeError(f"手动输入已拒绝：{error}")

    def _automatic_engines(self) -> list[FlowEngine]:
        """Snapshot before taking the input lock (never invert session/input locks)."""
        with self.session.lock:
            engines = [runner.engine for runner in self.session.runners.values()]
            engines.append(self.session.engine)
        return list({id(engine): engine for engine in engines if isinstance(engine, FlowEngine)}.values())

    @contextlib.contextmanager
    def _manual_input(self) -> Iterator[None]:
        """Manual input takes over persistent pointers before sending its own input."""
        # Signal cooperative agent cancellation before waiting for input I/O.
        taken_over = self._agents.begin_manual()
        try:
            self._takeover_from_policy()
            engines = self._automatic_engines()
            with self.session._input_lock:
                if taken_over:
                    self._agents.release_owners(taken_over, self.session.controller)
                if self.session._manual_touch:
                    raise ActionDeferredError("手动手势进行中，请稍后执行")
                self.session._manual_touch = True
                try:
                    for engine in engines:
                        if engine.result == "running" and engine.uses_scheduled_touches:
                            engine.pause_execution()
                    yield
                finally:
                    self.session._manual_touch = False
        finally:
            self._agents.end_manual()
            self._agents.announce(taken_over)

    def run_action(self, action: dict[str, Any]) -> str:
        """手动单步与后台执行互斥，但永不阻塞 capture 的状态锁。"""
        if self.session.policy.active:
            raise RuntimeError("策略运行中不能单独执行动作，请先停止策略")
        with self.session._execution_lock:
            if self.session._stop.is_set():
                raise RuntimeError("会话已关闭")
            if any(
                engine.result == "running" and engine.uses_scheduled_touches for engine in self._automatic_engines()
            ):
                raise RuntimeError("多指流程运行中不能单独执行动作，请先停止流程")
            frame = self.session._latest_frame
            if frame is not None and not self.session.running:
                self.session.engine.perceive(frame)
            if isinstance(self.session.engine, FlowEngine):
                return self.session.engine.run_action(action)
            with self._manual_input():
                return self.session.engine.run_action(action)

    def touch(self, phase: str, x: float, y: float, owner: str | None = None) -> None:
        """实时触控（画面栏拖动时逐事件转发）。

        move 不写事件（拖动一次会来上百个），只在 down/up 留痕。
        """
        if phase not in ("down", "move", "up"):
            # 在会话层统一校验：各控制器行为保持一致
            raise ValueError(f"phase 必须是 down/move/up，收到: {phase}")
        with self.session.lock:
            controller = self.session.controller
        if owner is not None and is_agent_owner(owner):
            with self._agents.context(owner):
                self._agents.touch(controller, phase, x, y, validate_agent_owner(owner))
            return
        validate_manual_owner(owner)
        if phase == "down":
            # 手动按下才算"接管"；move/up 是收尾，不能误停策略。
            self._takeover_from_policy()
        engines = self._automatic_engines() if phase == "down" else []
        taken_over = self._agents.begin_manual() if phase == "down" else ()
        try:
            with self.session._input_lock:
                if self.session._stop.is_set():
                    return
                if taken_over:
                    self._agents.release_owners(taken_over, controller)
                if self._agents.manual_gate_held() and not self.session._legacy_manual_touch:
                    raise ActionDeferredError("实时输入进行中，请先释放 device.input")
                if phase == "down" and self.session._legacy_manual_touch:
                    raise ValueError("legacy touch 已按下")
                if phase == "move" and not self.session._legacy_manual_touch:
                    raise ValueError("legacy touch 尚未按下")
                try:
                    if phase == "down":
                        self.session._legacy_manual_touch = True
                        self._pause_scheduled(engines)
                    touch = getattr(controller, "touch", None)
                    if callable(touch):
                        touch(phase, x, y)
                    elif phase == "up":
                        controller.click(x, y)
                except BaseException:
                    self.session._legacy_manual_touch = False
                    raise
                finally:
                    if phase == "up":
                        self.session._legacy_manual_touch = False
                    self._refresh_manual_gate()
        finally:
            if phase == "down":
                self._agents.end_manual()
                self._agents.announce(taken_over)
        if phase == "down":
            self.session._touch_from = (x, y)
            self.session._input_seq += 1
            self.session.emit(
                "engine.event",
                {
                    "deviceId": self.session.device_id,
                    "seq": self.session._input_seq,
                    "ts": time.time(),
                    "type": "manual_input",
                    "node": self.session.engine.current,
                    "edge": None,
                    "message": f"手动触控 按下 ({x:.3f}, {y:.3f})",
                },
            )
        elif phase == "up":
            start = getattr(self.session, "_touch_from", None)
            detail = (
                f"({x:.3f}, {y:.3f})" if start is None else f"({start[0]:.3f}, {start[1]:.3f}) → ({x:.3f}, {y:.3f})"
            )
            self.session._input_seq += 1
            self.session.emit(
                "engine.event",
                {
                    "deviceId": self.session.device_id,
                    "seq": self.session._input_seq,
                    "ts": time.time(),
                    "type": "manual_input",
                    "node": self.session.engine.current,
                    "edge": None,
                    "message": f"手动触控 {detail}",
                },
            )

    def tap(self, x: float, y: float, owner: str | None = None, button: str = "left") -> None:
        """归一化坐标轻触。"""
        started = time.perf_counter()
        with self.session.lock:
            controller = self.session.controller
        if owner is not None and is_agent_owner(owner):
            with self._agents.context(owner) as cancel_event:
                if self.session._stop.is_set():
                    return
                self._agents.tap(controller, x, y, cancel_event, button=button)
            return
        validate_manual_owner(owner)
        with self._manual_input():
            if self.session._stop.is_set():
                return
            if button == "left":
                controller.click(x, y)
            elif getattr(controller, "supports_mouse_buttons", False):
                controller.click(x, y, button=button)
            else:
                raise RuntimeError("当前设备不支持右键")
        self.session._emit_input("手动点击", f"({x:.3f}, {y:.3f})", started)

    def swipe(
        self, x1: float, y1: float, x2: float, y2: float, duration: float, owner: str | None = None
    ) -> None:
        """归一化坐标滑动。"""
        started = time.perf_counter()
        with self.session.lock:
            controller = self.session.controller
        if owner is not None and is_agent_owner(owner):
            with self._agents.context(owner) as cancel_event:
                if self.session._stop.is_set():
                    return
                self._agents.swipe(
                    controller, x1, y1, x2, y2, duration, cancel_event
                )
            return
        validate_manual_owner(owner)
        with self._manual_input():
            if self.session._stop.is_set():
                return
            controller.swipe(x1, y1, x2, y2, duration=duration)
        self.session._emit_input(
            "手动滑动", f"({x1:.2f}, {y1:.2f}) → ({x2:.2f}, {y2:.2f}) {duration * 1000:.0f}ms", started
        )

    def scroll(
        self,
        x: float,
        y: float,
        delta_x: float,
        delta_y: float,
        owner: str | None = None,
    ) -> None:
        """鼠标滚轮：delta_y 为正向上滚，负向下滚。"""
        started = time.perf_counter()
        with self.session.lock:
            controller = self.session.controller
        if owner is not None and is_agent_owner(owner):
            with self._agents.context(owner) as cancel_event:
                if self.session._stop.is_set():
                    return
                self._agents.scroll(controller, x, y, delta_x, delta_y, cancel_event)
            return
        validate_manual_owner(owner)
        with self._manual_input():
            if self.session._stop.is_set():
                return
            sender = getattr(controller, "scroll", None)
            if not callable(sender):
                raise RuntimeError("当前设备不支持鼠标滚轮")
            sender(x, y, delta_x, delta_y)
        self.session._emit_input(
            "手动滚轮", f"({x:.2f}, {y:.2f}) Δ({delta_x:+.1f}, {delta_y:+.1f})", started
        )

    def text(self, value: str, owner: str | None = None) -> None:
        """手动文字输入：转发当前控制器的 text（ADB input text / 本机窗口输入）。"""
        text = (value or "").replace("\n", " ").strip()
        if not text:
            return
        started = time.perf_counter()
        with self.session.lock:
            controller = self.session.controller
        if owner is not None and is_agent_owner(owner):
            with self._agents.context(owner) as cancel_event:
                if self.session._stop.is_set():
                    return
                self._agents.text(controller, text, cancel_event)
            return
        validate_manual_owner(owner)
        with self._manual_input():
            if self.session._stop.is_set():
                return
            sender = getattr(controller, "text", None)
            if not callable(sender):
                raise RuntimeError("当前设备不支持文字输入")
            sender(text)
        self.session._emit_input("手动输入", text[:60], started)

    def press(self, name: str, owner: str | None = None) -> None:
        """功能键（back/home/recents/power/volume_*）。"""
        started = time.perf_counter()
        with self.session.lock:
            controller = self.session.controller
        if owner is not None and is_agent_owner(owner):
            with self._agents.context(owner) as cancel_event:
                if self.session._stop.is_set():
                    return
                self._agents.press(controller, name, cancel_event)
            return
        validate_manual_owner(owner)
        with self._manual_input():
            if self.session._stop.is_set():
                return
            if hasattr(controller, "press"):
                controller.press(name)
            else:
                controller.key(name)
        self.session._emit_input("手动按键", name, started)

    def keyboard(self, events: list[dict[str, Any]], owner: str | None = None) -> None:
        """发送完整的 down/up 键盘事件序列。"""
        started = time.perf_counter()
        with self.session.lock:
            controller = self.session.controller
        if owner is not None and is_agent_owner(owner):
            with self._agents.context(owner) as cancel_event:
                if self.session._stop.is_set():
                    return
                sender = getattr(controller, "keyboard", None)
                if not callable(sender):
                    raise RuntimeError("当前设备不支持键盘事件序列")
                sender(events, cancel_event=cancel_event)
            return
        validate_manual_owner(owner)
        with self._manual_input():
            if self.session._stop.is_set():
                return
            sender = getattr(controller, "keyboard", None)
            if not callable(sender):
                raise RuntimeError("当前设备不支持键盘事件序列")
            sender(events)
        self.session._emit_input("键盘事件", f"{len(events)} 项", started)

    def screen_point(self, x: float, y: float) -> dict[str, float]:
        """归一化位置 → 目标窗口所在桌面的屏幕像素坐标（只读）。"""
        with self.session.lock:
            controller = self.session.controller
        mapper = getattr(controller, "screen_point", None)
        if not callable(mapper):
            raise RuntimeError("当前设备没有桌面坐标")
        return mapper(x, y)

    def _emit_input(self, title: str, detail: str, started: float) -> None:
        cost_ms = (time.perf_counter() - started) * 1000
        with self.session.lock:
            self.session._input_seq += 1
        self.session.emit(
            "engine.event",
            {
                "deviceId": self.session.device_id,
                "seq": self.session._input_seq,
                "ts": time.time(),
                "type": "manual_input",
                "node": self.session.engine.current,
                "edge": None,
                "message": f"{title} {detail}（{cost_ms:.1f}ms）",
            },
        )
