"""引擎侧后台动作队列：长按/循环操作不依赖界面，可停止、有预算、按设备加输入锁。

这是给 AI 的"后台任务"底座：AI 把一段动作序列（点击/滑动/按键/触控/摇杆/等待）
提交给引擎，引擎在后台线程执行；同一台设备同时只允许一个后台任务，避免和
前台手动控制/工作流抢输入。真正的 LLM 决策仍在 AIChat；这里只保证执行可靠。
"""

from __future__ import annotations

import logging
import math
import threading
import time
import uuid
from typing import Any

logger = logging.getLogger("gamepilot.core.agent_queue")

MAX_ACTIONS = 500
MAX_REPEAT = 1000
MAX_INTERVAL_MS = 60_000
MAX_DURATION_MS = 3_600_000

_DIRECTIONS: dict[str, tuple[float, float]] = {
    "up": (0.0, -1.0),
    "down": (0.0, 1.0),
    "left": (-1.0, 0.0),
    "right": (1.0, 0.0),
    "up_right": (math.sqrt(0.5), -math.sqrt(0.5)),
    "down_right": (math.sqrt(0.5), math.sqrt(0.5)),
    "down_left": (-math.sqrt(0.5), math.sqrt(0.5)),
    "up_left": (-math.sqrt(0.5), -math.sqrt(0.5)),
}


def _number(value: Any, name: str, default: float | None = None) -> float:
    if value is None and default is not None:
        return default
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ValueError(f"{name} 必须是数字")
    return float(value)


def _direction(value: Any) -> tuple[float, float]:
    key = str(value or "").strip().lower().replace("-", "_").replace("+", "_")
    if key in _DIRECTIONS:
        return _DIRECTIONS[key]
    if 2 <= len(key) <= 4 and all(char in "wasd" for char in key):
        dx = sum(-1 if char == "a" else 1 if char == "d" else 0 for char in key)
        dy = sum(-1 if char == "w" else 1 if char == "s" else 0 for char in key)
        if dx or dy:
            length = math.hypot(dx, dy)
            return (dx / length, dy / length)
    raise ValueError(f"无法识别的摇杆方向: {value}")


class AgentTaskQueue:
    """按设备串行执行后台动作序列。"""

    def __init__(self, notify: Any) -> None:
        self._notify = notify
        self._tasks: dict[str, dict[str, Any]] = {}
        self._events: dict[str, threading.Event] = {}
        self._locks: dict[str, threading.Lock] = {}
        self._lock = threading.Lock()

    # ---------- 对外 API ----------

    def submit(
        self,
        *,
        device_id: str,
        session: Any,
        actions: list[dict[str, Any]],
        repeat: int = 1,
        interval_ms: int = 0,
        max_duration_ms: int = MAX_DURATION_MS,
        name: str = "",
        owner: str | None = None,
        cancel_event: threading.Event | None = None,
    ) -> dict[str, Any]:
        device_id = (device_id or "").strip()
        if not device_id:
            raise ValueError("deviceId 不能为空")
        if not isinstance(actions, list) or not actions:
            raise ValueError("actions 不能为空")
        if len(actions) > MAX_ACTIONS:
            raise ValueError(f"actions 最多 {MAX_ACTIONS} 条")
        repeat = max(1, min(MAX_REPEAT, int(repeat)))
        interval_ms = max(0, min(MAX_INTERVAL_MS, int(interval_ms)))
        max_duration_ms = max(100, min(MAX_DURATION_MS, int(max_duration_ms)))
        device_lock = self._locks.setdefault(device_id, threading.Lock())
        if not device_lock.acquire(blocking=False):
            raise ValueError("这台设备已有后台任务在跑；先停止它再提交")
        task_id = f"agent_{uuid.uuid4().hex[:12]}"
        task = {
            "id": task_id,
            "deviceId": device_id,
            "name": name or "后台任务",
            "status": "queued",
            "step": 0,
            "total": len(actions) * repeat,
            "actions": actions,
            "repeat": repeat,
            "intervalMs": interval_ms,
            "maxDurationMs": max_duration_ms,
            "createdAt": time.time(),
            "error": None,
        }
        event = cancel_event if cancel_event is not None else threading.Event()
        with self._lock:
            self._tasks[task_id] = task
            self._events[task_id] = event
        thread = threading.Thread(
            target=self._run,
            args=(task, session, device_lock, event, owner),
            name=f"agent-{task_id}",
            daemon=True,
        )
        thread.start()
        return {"taskId": task_id, "task": dict(task)}

    def cancel(self, task_id: str) -> bool:
        event = self._events.get(task_id)
        if event is None:
            return False
        event.set()
        return True

    def cancel_all_active(self) -> int:
        """取消所有排队/运行中的任务，返回取消（发信号）的任务数。"""
        with self._lock:
            ids = [
                task_id
                for task_id, task in self._tasks.items()
                if task.get("status") in ("queued", "running")
            ]
        return sum(1 for task_id in ids if self.cancel(task_id))

    def cancel_for_device(self, device_id: str) -> int:
        """取消某台设备上排队/运行中的后台任务，返回取消（发信号）的任务数。"""
        target = (device_id or "").strip()
        with self._lock:
            ids = [
                task_id
                for task_id, task in self._tasks.items()
                if task.get("deviceId") == target and task.get("status") in ("queued", "running")
            ]
        return sum(1 for task_id in ids if self.cancel(task_id))

    def list_tasks(self) -> list[dict[str, Any]]:
        with self._lock:
            return [dict(task) for task in self._tasks.values()]

    def get(self, task_id: str) -> dict[str, Any] | None:
        with self._lock:
            task = self._tasks.get(task_id)
            return dict(task) if task else None

    # ---------- 执行 ----------

    def _notify_task(self, task: dict[str, Any], kind: str, **extra: Any) -> None:
        payload = {
            "taskId": task["id"],
            "kind": kind,
            "name": task["name"],
            "deviceId": task["deviceId"],
            "status": task["status"],
            "step": task["step"],
            "total": task["total"],
            **extra,
        }
        try:
            self._notify(payload)
        except Exception:  # 通知失败不能影响执行
            logger.exception("后台任务通知失败")

    def _run(
        self,
        task: dict[str, Any],
        session: Any,
        device_lock: threading.Lock,
        event: threading.Event,
        owner: str | None,
    ) -> None:
        deadline = time.monotonic() + task["maxDurationMs"] / 1000
        task["status"] = "running"
        self._notify_task(task, "started")
        try:
            for cycle in range(task["repeat"]):
                for index, action in enumerate(task["actions"]):
                    if event.is_set():
                        task["status"] = "cancelled"
                        self._notify_task(task, "cancelled")
                        return
                    if time.monotonic() > deadline:
                        raise RuntimeError("后台任务超过时长预算")
                    self._execute(session, action, event, owner)
                    if event.is_set():
                        task["status"] = "cancelled"
                        self._notify_task(task, "cancelled")
                        return
                    task["step"] += 1
                    self._notify_task(task, "step", action=action.get("type") or "?")
                    is_last = cycle == task["repeat"] - 1 and index == len(task["actions"]) - 1
                    if not is_last and not self._sleep(event, task["intervalMs"] / 1000):
                        task["status"] = "cancelled"
                        self._notify_task(task, "cancelled")
                        return
            task["status"] = "done"
            self._notify_task(task, "done")
        except Exception as exc:
            if event.is_set():
                task["status"] = "cancelled"
                self._notify_task(task, "cancelled")
                return
            task["status"] = "failed"
            task["error"] = str(exc)
            logger.warning("后台任务失败 %s: %s", task["id"], exc)
            self._notify_task(task, "error", error=str(exc))
        finally:
            if device_lock.locked():
                device_lock.release()

    @staticmethod
    def _sleep(event: threading.Event, seconds: float) -> bool:
        if seconds <= 0:
            return not event.is_set()
        return not event.wait(seconds)

    def _execute(
        self, session: Any, action: dict[str, Any], event: threading.Event, owner: str | None
    ) -> None:
        scope = {"owner": owner} if owner else {}
        if not isinstance(action, dict):
            raise ValueError("action 必须是对象")
        kind = str(action.get("type") or "").strip()
        if kind == "tap":
            session.tap(_number(action.get("x"), "x"), _number(action.get("y"), "y"), **scope)
        elif kind == "swipe":
            session.swipe(
                _number(action.get("x"), "x"),
                _number(action.get("y"), "y"),
                _number(action.get("toX", action.get("to_x")), "toX"),
                _number(action.get("toY", action.get("to_y")), "toY"),
                _number(action.get("durationMs", action.get("duration_ms")), "durationMs", 300) / 1000,
                **scope,
            )
        elif kind == "key":
            session.press(str(action.get("key") or action.get("value") or ""), **scope)
        elif kind == "touch":
            session.touch(
                str(action.get("phase") or "down"),
                _number(action.get("x"), "x"),
                _number(action.get("y"), "y"),
                **scope,
            )
        elif kind == "joystick":
            dx, dy = _direction(action.get("direction"))
            strength = max(0.1, min(1.0, _number(action.get("strength"), "strength", 1.0)))
            duration = max(0.05, min(10.0, _number(action.get("durationMs"), "durationMs", 300) / 1000))
            center_x = _number(action.get("centerX"), "centerX", 0.18)
            center_y = _number(action.get("centerY"), "centerY", 0.8)
            radius = _number(action.get("radius"), "radius", 0.1)
            x = min(1.0, max(0.0, center_x + dx * radius * strength))
            y = min(1.0, max(0.0, center_y + dy * radius * strength))
            session.touch("down", center_x, center_y, **scope)
            try:
                session.touch("move", x, y, **scope)
                event.wait(duration)
            finally:
                session.touch("up", x, y, **scope)
        elif kind == "wait":
            event.wait(max(0.0, min(30.0, _number(action.get("ms"), "ms", 500) / 1000)))
        else:
            raise ValueError(f"不支持的 action 类型: {kind}")
