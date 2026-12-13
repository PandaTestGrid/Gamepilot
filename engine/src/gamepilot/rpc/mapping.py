"""Mapped keyboard actions; geometry interpretation lives in the shared executor."""
from __future__ import annotations

from typing import TYPE_CHECKING, Any

from ..protocol import METHOD_MAPPING_ACTION, METHOD_MAPPING_HEARTBEAT, METHOD_MAPPING_RELEASE
from ..sessions.input import validate_realtime_input
from ..sessions.mapped_actions import CameraMappingBusyError
from .realtime_input import _device_id

if TYPE_CHECKING:
    from .session import SessionManager
    from .stdio import RpcServer


def register(server: RpcServer, manager: SessionManager) -> None:
    def session_owner(params: dict[str, Any], fields: set[str]) -> tuple[Any, str]:
        if params.keys() != fields:
            raise ValueError("mapping 参数缺失或包含未知字段")
        owner, _ = validate_realtime_input(params.get("owner"), {"type": "release"})
        return manager.get(_device_id(params)), owner

    @server.method(METHOD_MAPPING_ACTION)
    def action(params: dict[str, Any]) -> dict[str, Any]:
        session, owner = session_owner(params, {"deviceId", "owner", "profile", "key", "phase"})
        try:
            session.mapping.action(owner, params["profile"], params["key"], params["phase"])
        except CameraMappingBusyError as error:
            return {"ok": True, "accepted": False, "reason": "camera_busy", "message": str(error)}
        return {"ok": True}

    @server.method(METHOD_MAPPING_RELEASE)
    def release(params: dict[str, Any]) -> dict[str, Any]:
        session, owner = session_owner(params, {"deviceId", "owner"})
        session.mapping.release(owner)
        return {"ok": True}

    @server.method(METHOD_MAPPING_HEARTBEAT)
    def heartbeat(params: dict[str, Any]) -> dict[str, Any]:
        session, owner = session_owner(params, {"deviceId", "owner"})
        session.mapping.heartbeat(owner)
        return {"ok": True}
