"""引擎侧后台动作任务 RPC：`agent.run` / `agent.cancel` / `agent.tasks`。

任务在引擎线程里执行，关掉会话面板/切工作流不会停；同一设备同一时刻只允许
一个后台任务（输入锁），任务有轮数/时长预算，可随时停止。
"""

from __future__ import annotations

import logging
from typing import TYPE_CHECKING, Any

from ..core.agent_queue import AgentTaskQueue
from ..protocol import (
    METHOD_AGENT_CANCEL,
    METHOD_AGENT_RUN,
    METHOD_AGENT_TASKS,
    NOTIFY_AGENT,
)
from .params import optional_str, require_str

if TYPE_CHECKING:  # 避免循环导入
    from .session import SessionManager
    from .stdio import RpcServer

logger = logging.getLogger("gamepilot.rpc.agent")

__all__ = ["TASKS", "active_task_for", "register"]

TASKS: AgentTaskQueue | None = None


def active_task_for(device_id: str) -> dict[str, Any] | None:
    """该设备是否还有排队/运行中的后台任务（策略运行与它互斥，单设备单自动 owner）。"""
    queue = TASKS
    if queue is None:
        return None
    target = (device_id or "").strip()
    for task in queue.list_tasks():
        if task.get("deviceId") == target and task.get("status") in ("queued", "running"):
            return task
    return None


def register(server: RpcServer, manager: SessionManager) -> None:
    global TASKS
    TASKS = AgentTaskQueue(lambda payload: server.notify(NOTIFY_AGENT, payload))

    @server.method(METHOD_AGENT_RUN)
    def _run(params: dict[str, Any]) -> dict[str, Any]:
        device_id = require_str(params, "deviceId")
        actions = params.get("actions")
        if not isinstance(actions, list):
            raise ValueError("actions 必须是数组")
        repeat = params.get("repeat", 1)
        interval_ms = params.get("intervalMs", 0)
        max_duration_ms = params.get("maxDurationMs", 600_000)
        if not isinstance(repeat, int) or isinstance(repeat, bool):
            raise ValueError("repeat 必须是整数")
        if not isinstance(interval_ms, int) or isinstance(interval_ms, bool):
            raise ValueError("intervalMs 必须是整数")
        if not isinstance(max_duration_ms, int) or isinstance(max_duration_ms, bool):
            raise ValueError("maxDurationMs 必须是整数")
        session = manager.get(device_id)
        owner = require_str(params, "owner") if "owner" in params else None
        # 与 policy.run.start 的 active_task_for 检查互斥：check + submit 必须原子，
        # 否则两个 RPC 并发都能通过检查，随后同时发输入。
        with session._lifecycle_lock:
            if session.policy.active:
                raise ValueError("策略正在运行，请先停止策略再提交后台任务")
            task = TASKS.submit(
                device_id=device_id,
                session=session,
                actions=actions,
                repeat=repeat,
                interval_ms=interval_ms,
                max_duration_ms=max_duration_ms,
                name=optional_str(params, "name") or "",
                owner=owner,
                cancel_event=session.active_agent_event(owner) if owner else None,
            )
        logger.info("后台任务已提交: %s device=%s actions=%d", task["taskId"], device_id, len(actions))
        return task

    @server.method(METHOD_AGENT_CANCEL)
    def _cancel(params: dict[str, Any]) -> dict[str, Any]:
        task_id = require_str(params, "taskId")
        assert TASKS is not None
        return {"cancelled": TASKS.cancel(task_id)}

    @server.method(METHOD_AGENT_TASKS)
    def _tasks(params: dict[str, Any]) -> dict[str, Any]:
        assert TASKS is not None
        if "taskId" in params:
            task = TASKS.get(require_str(params, "taskId"))
            if task is None:
                return {"tasks": []}
            task.pop("actions", None)
            return {"tasks": [task]}
        return {"tasks": TASKS.list_tasks()}
