"""Agent/manual input ownership.

The engine, not a renderer window, is the authority for interactive input on a
device. Agent calls carry an ``agent:<uuid>`` owner. A real user intent
(``manual:<uuid>`` or a legacy manual RPC) revokes every active agent owner and
signals its cooperative cancel event before waiting for the controller lock.
"""

from __future__ import annotations

import contextlib
import re
import threading
from collections.abc import Callable, Iterator
from typing import Any

from ..core.action_exec import ActionDeferredError
from ..protocol import NOTIFY_SAFETY_INTERRUPT
from .held_keys import HeldKeysLease

_OWNER = re.compile(
    r"(manual|agent):[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\Z"
)


class AgentInputBusyError(RuntimeError):
    """Another AI session already owns interactive input on this device."""


class AgentInputTakenOverError(RuntimeError):
    """The user took control; this agent owner must not issue more input."""


class AgentInputArbiter:
    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._active: dict[str, threading.Event] = {}
        self._current: str | None = None
        self._revoked: set[str] = set()
        self._manual_intents = 0

    def acquire(self, owner: str) -> threading.Event:
        with self._lock:
            if owner in self._revoked:
                raise AgentInputTakenOverError("用户已接管设备控制，请先停止本次 AI 操作")
            if self._manual_intents:
                raise AgentInputTakenOverError("用户正在操作设备，AI 不抢占输入")
            if self._current is not None and self._current != owner:
                raise AgentInputBusyError("设备正由另一个 AI 会话控制")
            event = self._active.get(owner)
            if event is None:
                event = threading.Event()
                self._active[owner] = event
            self._current = owner
            return event

    def ensure(self, owner: str) -> threading.Event:
        """Authorize an owner-scoped RPC, including clients predating acquire()."""
        with self._lock:
            event = self._active.get(owner)
            if event is not None:
                if event.is_set() or owner in self._revoked:
                    raise AgentInputTakenOverError("用户已接管设备控制，请先停止本次 AI 操作")
                return event
        return self.acquire(owner)

    def cancel(self, owner: str) -> None:
        with self._lock:
            event = self._active.get(owner)
            if event is not None:
                event.set()

    def release(self, owner: str) -> None:
        with self._lock:
            self._active.pop(owner, None)
            if self._current == owner:
                self._current = None

    def begin_manual(self) -> tuple[str, ...]:
        """Revoke active agents immediately, before the caller waits for input I/O."""
        with self._lock:
            self._manual_intents += 1
            owners = tuple(self._active)
            for owner, event in self._active.items():
                event.set()
                self._revoked.add(owner)
            self._active.clear()
            self._current = None
            return owners

    def end_manual(self) -> None:
        with self._lock:
            self._manual_intents = max(0, self._manual_intents - 1)

    def active_event(self, owner: str) -> threading.Event:
        with self._lock:
            event = self._active.get(owner)
            if event is None or event.is_set() or self._current != owner:
                raise AgentInputTakenOverError("AI 输入租约已失效")
            return event

    def is_active(self, owner: str) -> bool:
        with self._lock:
            event = self._active.get(owner)
            return event is not None and not event.is_set() and owner not in self._revoked

    def any_active(self) -> bool:
        with self._lock:
            return any(
                owner not in self._revoked and not event.is_set()
                for owner, event in self._active.items()
            )

    def cancel_all(self) -> tuple[str, ...]:
        with self._lock:
            owners = tuple(self._active)
            for owner, event in self._active.items():
                event.set()
                self._revoked.add(owner)
            self._active.clear()
            self._current = None
            return owners

    def reset(self) -> None:
        """Session lifecycle reset: discard all old owners and cancellation state."""
        with self._lock:
            for event in self._active.values():
                event.set()
            self._active.clear()
            self._revoked.clear()
            self._current = None
            self._manual_intents = 0


def is_agent_owner(owner: str) -> bool:
    return owner.startswith("agent:")


def validate_control_owner(owner: object) -> str:
    if not isinstance(owner, str) or _OWNER.fullmatch(owner) is None:
        raise ValueError("owner 必须是 manual:<UUID> 或 agent:<UUID>")
    return owner


def validate_agent_owner(owner: object) -> str:
    if not isinstance(owner, str) or _OWNER.fullmatch(owner) is None or not is_agent_owner(owner):
        raise ValueError("agent 控制必须使用 agent:<UUID> owner")
    return owner


def validate_manual_owner(owner: object | None) -> str | None:
    if owner is None:
        return None
    if not isinstance(owner, str) or _OWNER.fullmatch(owner) is None or is_agent_owner(owner):
        raise ValueError("手动控制必须使用 manual:<UUID> owner")
    return owner


class AgentInputBridge:
    """Arbitrate who may send input; the bound controller decides how to send it."""

    def __init__(
        self,
        session: Any,
        automatic_engines: Callable[[], list[Any]],
        release_owner: Callable[[str, Any], None],
    ) -> None:
        self.session = session
        self._automatic_engines = automatic_engines
        self._release_owner = release_owner
        self._arbiter = AgentInputArbiter()
        self._held_keys = HeldKeysLease()
        self._legacy_owner: str | None = None
        self._legacy_point: tuple[float, float] = (0.0, 0.0)

    def acquire(self, owner: str, pointer_session: str | None = None) -> None:
        owner = validate_agent_owner(owner)
        if pointer_session is not None:
            validate_agent_owner(pointer_session)
        self._arbiter.acquire(owner)
        with self.session._input_lock:
            if self.manual_gate_held():
                self._arbiter.release(owner)
                raise ActionDeferredError("用户正在操作设备，AI 不抢占输入")
            if not self._arbiter.is_active(owner):
                raise AgentInputTakenOverError("用户已接管设备控制，请先停止本次 AI 操作")
            controller = self.session.controller
            pointer = getattr(controller, "agent_pointer", None)
            if pointer_session and pointer is not None and controller.post in ("global", "hybrid"):
                try:
                    pointer.begin(pointer_session)
                except Exception:
                    self._arbiter.release(owner)
                    raise

    def cancel(self, owner: str) -> None:
        self._arbiter.cancel(validate_agent_owner(owner))

    def active_event(self, owner: str) -> threading.Event:
        return self._arbiter.active_event(validate_agent_owner(owner))

    def held_keys(self, owner: str, op: str, keys: list[str]) -> list[str]:
        # Persistent input is never allowed to implicitly re-acquire a revoked lease.
        event = self.active_event(owner)
        if op == "heartbeat":
            self._held_keys.renew(owner)
            return []

        def expire() -> None:
            with self.session._input_lock:
                if self._held_keys.owner == owner:
                    self._held_keys.release(owner)
                    self._arbiter.release(owner)

        with self.context(owner) as cancel:
            if event is not cancel or cancel.is_set():
                raise AgentInputTakenOverError("持续按键已取消")
            return self._held_keys.update(owner, self.session.controller, op, keys, cancel, expire)

    def end_pointer(self, owner: str) -> None:
        validate_agent_owner(owner)
        with self.session._input_lock:
            end = getattr(self.session.controller, "end_agent_pointer", None)
            if callable(end):
                end(owner)

    def release(self, owner: str, controller: Any) -> None:
        owner = validate_agent_owner(owner)
        # 先唤醒长滑动的等待，再拿输入锁释放尚未收尾的按下，最后才允许下个 owner。
        self._arbiter.cancel(owner)
        with self.session._input_lock:
            self.release_owners((owner,), controller)
            self._arbiter.release(owner)

    def ensure(self, owner: str) -> threading.Event:
        return self._arbiter.ensure(validate_agent_owner(owner))

    def any_active(self) -> bool:
        return self._arbiter.any_active()

    def has_active(self) -> bool:
        return self.any_active()

    def begin_manual(self) -> tuple[str, ...]:
        owners = self._arbiter.begin_manual()
        abandon = getattr(self.session.controller, "abandon_agent_pointer", None)
        if callable(abandon):
            pointer = abandon()
            if pointer and not owners:
                self.announce((pointer,))
        return owners

    def take_over_pointer(self) -> None:
        if not getattr(getattr(self.session.controller, "agent_pointer", None), "owner", None):
            return
        owners = self.begin_manual()
        try:
            with self.session._input_lock:
                self.release_owners(owners, self.session.controller)
        finally:
            self.end_manual()
            self.announce(owners)

    def end_manual(self) -> None:
        self._arbiter.end_manual()

    def manual_gate_held(self) -> bool:
        return bool(
            self.session._legacy_manual_touch
            or any(
                not is_agent_owner(owner)
                for owner, _ in self.session._realtime_touches
            )
            or any(
                not is_agent_owner(owner)
                for owner, _ in self.session._realtime_keys
            )
        )

    @contextlib.contextmanager
    def context(self, owner: str) -> Iterator[threading.Event]:
        owner = validate_agent_owner(owner)
        event = self._arbiter.ensure(owner)
        if self.session.policy.active:
            raise ActionDeferredError("策略运行中，AI 不抢占设备")
        engines = self._automatic_engines()
        if any(
            engine.result == "running" and engine.uses_scheduled_touches
            for engine in engines
        ):
            raise ActionDeferredError("工作流运行中，AI 不抢占设备")
        with self.session._input_lock:
            if self.session._stop.is_set():
                raise RuntimeError("会话已关闭")
            if event.is_set():
                raise AgentInputTakenOverError("用户已接管设备控制，请先停止本次 AI 操作")
            if self.manual_gate_held():
                raise ActionDeferredError("用户正在操作设备，AI 不抢占输入")
            controller = self.session.controller
            if not hasattr(controller, "agent_pointer"):
                yield event
                return
            controller.agent_cancel = event
            try:
                yield event
            finally:
                controller.agent_cancel = None

    def announce(self, owners: tuple[str, ...]) -> None:
        if owners:
            self.session.emit(
                NOTIFY_SAFETY_INTERRUPT,
                {
                    "reason": "manual_input",
                    "deviceId": self.session.device_id,
                    "takenOver": list(owners),
                },
            )

    def release_owners(self, owners: tuple[str, ...], controller: Any) -> None:
        errors: list[Exception] = []
        for owner in owners:
            try:
                self._held_keys.release(owner)
            except Exception as error:
                errors.append(error)
            try:
                self._release_owner(owner, controller)
            except Exception as error:
                errors.append(error)
        if self._legacy_owner in owners:
            try:
                x, y = self._legacy_point
                sender = getattr(self.session.controller, "touch", None)
                if callable(sender):
                    sender("up", x, y)
                self._legacy_owner = None
            except Exception as error:
                errors.append(error)
        if errors:
            raise RuntimeError(f"AI 输入尚未安全释放：{errors[0]}")

    def touch(self, controller: Any, phase: str, x: float, y: float, owner: str) -> None:
        if self.session._legacy_manual_touch or self.manual_gate_held():
            raise ActionDeferredError("用户正在操作设备，AI 不抢占输入")
        if phase == "down":
            if self._legacy_owner is not None:
                raise ValueError("legacy touch 已按下")
        elif self._legacy_owner != owner:
            raise ValueError("legacy touch 尚未按下或不属于当前 owner")
        sender = getattr(controller, "touch", None)
        if not callable(sender):
            if phase == "up":
                controller.click(x, y)
            return
        if phase != "up":
            self._legacy_owner = owner
        self._legacy_point = (x, y)
        try:
            sender(phase, x, y)
        except BaseException:
            if phase == "down":
                self._legacy_owner = None
            raise
        else:
            if phase == "up" and self._legacy_owner == owner:
                self._legacy_owner = None

    @staticmethod
    def _cancel_options(controller: Any, cancel_event: threading.Event) -> dict[str, threading.Event]:
        # 只有声明支持协作取消的设备才接受该参数。不能捕获 TypeError 后重发一次输入。
        if getattr(controller, "supports_input_cancellation", False):
            return {"cancel_event": cancel_event}
        return {}

    @classmethod
    def tap(
        cls,
        controller: Any,
        x: float,
        y: float,
        cancel_event: threading.Event,
        *,
        button: str = "left",
    ) -> None:
        if button == "left":
            controller.click(x, y, **cls._cancel_options(controller, cancel_event))
        elif getattr(controller, "supports_mouse_buttons", False):
            controller.click(x, y, button=button, **cls._cancel_options(controller, cancel_event))
        else:
            raise RuntimeError("当前设备不支持右键")

    @classmethod
    def swipe(
        cls,
        controller: Any,
        x1: float,
        y1: float,
        x2: float,
        y2: float,
        duration: float,
        cancel_event: threading.Event,
    ) -> None:
        controller.swipe(x1, y1, x2, y2, duration=duration, **cls._cancel_options(controller, cancel_event))

    @classmethod
    def scroll(
        cls,
        controller: Any,
        x: float,
        y: float,
        delta_x: float,
        delta_y: float,
        cancel_event: threading.Event,
    ) -> None:
        sender = getattr(controller, "scroll", None)
        if not callable(sender):
            raise RuntimeError("当前设备不支持鼠标滚轮")
        sender(x, y, delta_x, delta_y, **cls._cancel_options(controller, cancel_event))

    @classmethod
    def press(cls, controller: Any, name: str, cancel_event: threading.Event) -> None:
        if hasattr(controller, "press"):
            controller.press(name, **cls._cancel_options(controller, cancel_event))
        else:
            controller.key(name)

    @classmethod
    def text(cls, controller: Any, value: str, cancel_event: threading.Event) -> None:
        sender = getattr(controller, "text", None)
        if not callable(sender):
            raise RuntimeError("当前设备不支持文字输入")
        sender(value, **cls._cancel_options(controller, cancel_event))
