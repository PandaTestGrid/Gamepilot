"""全局急停 / 用户接管：停止活动任务并释放按住的输入。

由全局输入监听调用；每个会话独立 try/except，一台设备出错不能挡住其它设备。
"""

from __future__ import annotations

import logging
from collections.abc import Callable, Iterable
from typing import Any

logger = logging.getLogger("gamepilot.core.emergency_stop")


def _call_counter(callback: Callable[[], int] | None) -> int:
    if callback is None:
        return 0
    try:
        return int(callback() or 0)
    except Exception:
        logger.exception("急停：取消任务失败")
        return 0


def _new_summary() -> dict[str, Any]:
    return {"workflows": [], "policy": [], "jev": [], "backgroundTasks": 0, "aiChats": 0}


def _is_foreground_pc(session: Any) -> bool:
    """是不是在“会抢用户鼠标/焦点”的 PC 窗口设备上（Windows global/hybrid、macOS global）。"""
    controller = getattr(session, "controller", None)
    if controller is None:
        return False
    if getattr(controller, "post_to_pid", None) is False:
        return True
    post = getattr(controller, "post", None)
    return isinstance(post, str) and post in ("global", "hybrid")


def _running_roots(session: Any) -> list[str]:
    try:
        with session.lock:
            return [
                runner.root
                for runner in session.runners.values()
                if session._runner_busy(runner)
            ]
    except Exception:
        logger.exception("读取运行中的工作流失败（设备 %s）", getattr(session, "device_id", ""))
        return []


def _session_busy(session: Any) -> bool:
    for name in ("policy", "jev"):
        runtime = getattr(session, name, None)
        if runtime is not None and getattr(runtime, "active", False):
            return True
    if _running_roots(session):
        return True
    return bool(getattr(session, "running", False))


def _stop_session(session: Any, summary: dict[str, Any], reason: str) -> None:
    device_id = str(getattr(session, "device_id", "") or "")
    for name in ("policy", "jev"):
        try:
            runtime = getattr(session, name, None)
            if runtime is not None and getattr(runtime, "active", False):
                runtime.stop(reason=reason)
                summary[name].append(device_id)
        except Exception:
            logger.exception("急停：停止 %s 失败（设备 %s）", name, device_id)
    # 先停父工作流（通常路径更短），被一并停掉的子工作流不再重复 stop，
    # 否则对已停的子工作流再调 stop_run 会把它自己的定时排期清掉。
    for root in sorted(_running_roots(session), key=len):
        try:
            if not session._root_busy(root):
                continue
            session.stop_run(root)
            summary["workflows"].append({"deviceId": device_id, "root": root})
        except Exception:
            logger.exception("急停：停止工作流失败（设备 %s，%s）", device_id, root)
    try:
        session.release_realtime()
    except Exception:
        logger.warning("急停：释放实时输入失败（设备 %s）", device_id, exc_info=True)


def stop_all_activities(
    sessions: Iterable[Any],
    *,
    cancel_background_tasks: Callable[[], int] | None = None,
    cancel_ai_chats: Callable[[], int] | None = None,
    reason: str = "Esc×2 急停",
) -> dict[str, Any]:
    summary = _new_summary()
    summary["backgroundTasks"] = _call_counter(cancel_background_tasks)
    summary["aiChats"] = _call_counter(cancel_ai_chats)
    for session in sessions:
        _stop_session(session, summary, reason)
    return summary


def interrupt_foreground_sessions(
    sessions: Iterable[Any],
    *,
    cancel_device_tasks: Callable[[str], int] | None = None,
    reason: str = "用户接管",
) -> dict[str, Any]:
    """用户动了键鼠：只中断正在抢鼠标/焦点的 PC 前台自动化，后台模式不受影响。"""
    summary = _new_summary()
    for session in sessions:
        if not _is_foreground_pc(session):
            continue
        device_id = str(getattr(session, "device_id", "") or "")
        tasks = 0
        if cancel_device_tasks is not None:
            try:
                tasks = int(cancel_device_tasks(device_id) or 0)
            except Exception:
                logger.exception("用户接管：取消后台任务失败（设备 %s）", device_id)
        summary["backgroundTasks"] += tasks
        if not _session_busy(session) and tasks == 0:
            continue
        _stop_session(session, summary, reason)
    return summary
