"""全局急停服务：监听系统用户输入，Esc×2 时停止所有自动化。

监听器由引擎进程启动（`stdio.main`），不属于 RPC 方法表；触发后直接停掉当前进程里
所有工作流/策略/Jev/后台任务/AI 请求，再广播 `safety.stop` 通知界面。
"""

from __future__ import annotations

import logging
import os
from typing import TYPE_CHECKING, Any

from ..core.emergency_stop import interrupt_foreground_sessions, stop_all_activities
from ..core.user_input import InputArbiter, InputDecision, PushToTalk, UserInputEvent
from ..protocol import NOTIFY_SAFETY_INTERRUPT, NOTIFY_SAFETY_STOP, NOTIFY_VOICE_PTT

if TYPE_CHECKING:
    from .stdio import RpcServer

logger = logging.getLogger("gamepilot.rpc.safety")

__all__ = ["install"]


def _cancel_background_tasks() -> int:
    from . import agent as agent_rpc

    queue = agent_rpc.TASKS
    return queue.cancel_all_active() if queue is not None else 0


def _cancel_ai_chats() -> int:
    from . import ai as ai_rpc

    return ai_rpc.JOBS.cancel_all()


def _cancel_live_video() -> int:
    from . import live_video as live_rpc

    return live_rpc.HUB.stop_all() if live_rpc.HUB is not None else 0


def _cancel_device_tasks(device_id: str) -> int:
    from . import agent as agent_rpc

    queue = agent_rpc.TASKS
    return queue.cancel_for_device(device_id) if queue is not None else 0


def _has_stopped(summary: dict[str, Any]) -> bool:
    return bool(
        summary.get("workflows")
        or summary.get("policy")
        or summary.get("jev")
        or summary.get("backgroundTasks")
        or summary.get("aiChats")
        or summary.get("liveVideo")
    )


def install(server: RpcServer) -> Any | None:
    """启动全局输入监听；不支持的平台 / 无权限 / 显式关闭时返回 None。"""
    if os.environ.get("GAMEPILOT_GLOBAL_STOP", "1").strip() == "0":
        logger.info("全局急停已由 GAMEPILOT_GLOBAL_STOP=0 关闭")
        return None
    manager = getattr(server, "sessions", None)
    if manager is None:
        return None
    from ..devices.input_tap import create_input_monitor

    arbiter = InputArbiter()
    push_to_talk = PushToTalk()

    def on_event(event: UserInputEvent) -> None:
        hotkey = push_to_talk.observe(event)
        if hotkey is not None:
            try:
                server.notify(NOTIFY_VOICE_PTT, {"state": hotkey})
            except Exception:
                logger.exception("按住说话通知发送失败")
        decision = arbiter.observe(event, agent_busy=True)
        if decision is InputDecision.IGNORE:
            return
        if decision is InputDecision.KILL:
            summary = stop_all_activities(
                manager.sessions.values(),
                cancel_background_tasks=_cancel_background_tasks,
                cancel_ai_chats=_cancel_ai_chats,
            )
            live_video = _cancel_live_video()
            if live_video:
                summary["liveVideo"] = live_video
            logger.warning("Esc×2 急停已触发: %s", summary)
            try:
                server.notify(NOTIFY_SAFETY_STOP, {"reason": "esc2", "stopped": summary})
            except Exception:
                logger.exception("急停通知发送失败")
            return
        for session in list(manager.sessions.values()):
            pointer = getattr(getattr(session, "controller", None), "agent_pointer", None)
            if pointer and pointer.owner and (not event.pointer_session or pointer.owner == event.pointer_session):
                session.take_over_pointer()
        if event.pointer_session:
            # Only hand back the foreground AI pointer. Never stop unrelated workflows.
            return
        summary = interrupt_foreground_sessions(
            manager.sessions.values(),
            cancel_device_tasks=_cancel_device_tasks,
        )
        if not _has_stopped(summary):
            return
        logger.info("用户接管：已停止 PC 前台自动化: %s", summary)
        try:
            server.notify(NOTIFY_SAFETY_INTERRUPT, {"reason": "user", "stopped": summary})
        except Exception:
            logger.exception("用户接管通知发送失败")

    monitor = create_input_monitor(on_event)
    if monitor is None:
        logger.info("当前平台不支持全局急停监听")
        return None
    if not monitor.start():
        logger.warning("全局急停监听未能启动（缺少权限或被系统拦截）")
        return None
    logger.info("全局急停已启用：1 秒内连按两次 Esc 停止所有自动化")
    return monitor
