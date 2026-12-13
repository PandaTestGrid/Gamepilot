"""Device-independent segmentation preview RPC; never mutates recognizers."""
from __future__ import annotations

from typing import TYPE_CHECKING, Any

from ..core.segmentation import service
from .params import optional_str

if TYPE_CHECKING:
    from .session import SessionManager
    from .stdio import RpcServer


def register(server: RpcServer, manager: SessionManager | None = None) -> None:
    @server.method("segmentation.status")
    def status(params: dict[str, Any]) -> dict[str, Any]:
        return service.status(optional_str(params, "mode") or "yoloe", optional_str(params, "model"))

    @server.method("segmentation.estimate")
    def estimate(params: dict[str, Any]) -> dict[str, Any]:
        return service.estimate(params)

    @server.method("segmentation.release")
    def release(params: dict[str, Any]) -> dict[str, Any]:
        return service.release()
