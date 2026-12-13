"""Human-readable depth-avoidance status for a running target follow."""
from __future__ import annotations

from typing import Any

from .follow_avoidance import MAX_DEPTH_AGE, GuardResult

_REASONS = {
    "center_clear": "三个方向都畅通",
    "center_unobserved": "中路有效像素不足（被角色屏蔽区或无效深度占掉）",
    "no_clear_sector": "左中右都有障碍或预警",
    "route_ok": "沿路线前进",
    "no_route": "没有可走的路线",
    "near_center": "正前方近处有障碍",
    "near_left": "左侧近处有障碍",
    "near_right": "右侧近处有障碍",
}


def report(result: GuardResult) -> dict[str, Any]:
    """Snapshot payload: what the guard decided and the numbers behind it."""
    analysis = getattr(result, "analysis", None) or {}
    latency = getattr(result, "latency", None)
    sectors = {name: analysis[name] for name in ("left", "center", "right") if isinstance(analysis.get(name), dict)}
    return {
        "state": result.state,
        "decision": analysis.get("decision"),
        "reason": analysis.get("reason"),
        "latencyMs": None if latency is None else round(latency * 1000),
        "sectors": sectors,
    }


def blocked_message(result: GuardResult, seconds: float) -> str:
    """Name the actual cause instead of one generic 'blocked' sentence."""
    head = f"已停止前进超过{seconds:.0f}秒："
    if result.state == "awaiting_depth":
        return head + "深度结果一直没有返回（模型加载或推理未完成）"
    if result.state == "stale_depth":
        latency = getattr(result, "latency", None)
        detail = "" if latency is None else f"，当前推理延迟{latency:.2f}秒"
        return head + f"深度结果已过期，超过{MAX_DEPTH_AGE}秒安全上限{detail}"
    if result.state == "rear_unobserved":
        return head + "向后移动无法观测"
    analysis = getattr(result, "analysis", None) or {}
    reason = analysis.get("reason")
    if reason == "no_route":
        return head + "规划不出路线：" + str(analysis.get("routeReason") or "未知原因")
    return head + (_REASONS.get(str(reason), f"避障判定={reason}") if reason else "避障判定为不可前进")
