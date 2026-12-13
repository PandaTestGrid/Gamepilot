"""Standalone visual-target runtime RPC; no map or route required."""
from __future__ import annotations

from typing import TYPE_CHECKING, Any

from ..nav.target_runtime import TargetManager
from .params import require_str

if TYPE_CHECKING:
    from .session import SessionManager
    from .stdio import RpcServer


def register(server: RpcServer, manager: SessionManager) -> TargetManager:
    runtime = TargetManager()

    @server.method("nav.target.start")
    def start(params: dict[str, Any]) -> dict[str, Any]:
        device_id = require_str(params, "deviceId")
        return runtime.start(manager.get(device_id), device_id, params)

    @server.method("nav.target.status")
    def status(params: dict[str, Any]) -> dict[str, Any]:
        run = runtime.get(require_str(params, "runId"))
        run.heartbeat()
        return run.snapshot()

    @server.method("nav.target.configure")
    def configure(params: dict[str, Any]) -> dict[str, Any]:
        return runtime.get(require_str(params, "runId")).configure(params)

    @server.method("nav.target.stop")
    def stop(params: dict[str, Any]) -> dict[str, Any]:
        return runtime.get(require_str(params, "runId")).stop()

    return runtime
