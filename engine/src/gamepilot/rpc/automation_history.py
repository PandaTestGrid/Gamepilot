"""Automation timeline RPC: append events/frames and recall a persisted range."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from ..core import automation_history
from ..protocol import METHOD_AUTOMATION_HISTORY_APPEND, METHOD_AUTOMATION_HISTORY_RECALL
from .params import require_str

if TYPE_CHECKING:
    from .session import SessionManager
    from .stdio import RpcServer

__all__ = ["register"]


def register(server: RpcServer, manager: SessionManager | None = None) -> None:
    _ = manager

    @server.method(METHOD_AUTOMATION_HISTORY_APPEND)
    def _append(params: dict[str, Any]) -> dict[str, Any]:
        return automation_history.append_events(
            require_str(params, "sessionId"),
            params.get("events"),
        )

    @server.method(METHOD_AUTOMATION_HISTORY_RECALL)
    def _recall(params: dict[str, Any]) -> dict[str, Any]:
        return automation_history.recall_events(
            require_str(params, "sessionId"),
            params.get("query"),
        )
