"""Engine-only bounded big-map direction alignment RPC."""
from __future__ import annotations

from typing import TYPE_CHECKING, Any

from ..nav import perception_store, store
from ..nav.alignment_runtime import AlignmentManager
from .params import require_str

if TYPE_CHECKING:
    from .session import SessionManager
    from .stdio import RpcServer


def register(server: RpcServer, manager: SessionManager) -> AlignmentManager:
    runtime = AlignmentManager()

    @server.method("nav.alignment.start")
    def start(params: dict[str, Any]) -> dict[str, Any]:
        device_id = require_str(params, "deviceId")
        map_id = require_str(params, "mapId")
        with store._LOCK:
            navmap, image = store.load_map(map_id)
            profile = perception_store.load_profile(map_id)
        return runtime.start(manager.get(device_id), device_id, map_id, image,
                             navmap.minimap_roi, profile, params)

    @server.method("nav.alignment.status")
    def status(params: dict[str, Any]) -> dict[str, Any]:
        run = runtime.get(require_str(params, "runId"))
        run.heartbeat()
        return run.snapshot()

    @server.method("nav.alignment.stop")
    def stop(params: dict[str, Any]) -> dict[str, Any]:
        return runtime.get(require_str(params, "runId")).stop()

    return runtime
