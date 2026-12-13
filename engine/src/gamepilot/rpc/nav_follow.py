"""Navigation follow RPC; request parsing and no-input localization probe."""

from __future__ import annotations

import time
from typing import TYPE_CHECKING, Any

from ..nav import localization_diagnostics, store, tracking, walkability, walkability_route
from ..nav.follow_runtime import FollowManager, latest_frame
from ..nav.motion_guard import motion_guard as _motion_guard
from .params import require_str

if TYPE_CHECKING:
    from .session import SessionManager
    from .stdio import RpcServer


def register(server: RpcServer, manager: SessionManager) -> None:
    runtime = FollowManager()

    @server.method("nav.follow.start")
    def start(params: dict[str, Any]) -> dict[str, Any]:
        device_id = require_str(params, "deviceId")
        map_id = require_str(params, "id")
        with store._LOCK:
            walkability_route.validate_follow(map_id, params)
            safety_guard = walkability.guard(map_id)
            motion_guard = _motion_guard(map_id, params)
            _navmap, image = store.load_map(map_id)
        return runtime.start(manager.get(device_id), device_id, image, params,
                             safety_guard=safety_guard, motion_guard=motion_guard)

    @server.method("nav.follow.probe")
    def probe(params: dict[str, Any]) -> dict[str, Any]:
        config = tracking.TrackingConfig.from_dict(params.get("tracking"))
        _navmap, image = store.load_map(require_str(params, "id"))
        frame = latest_frame(manager.get(require_str(params, "deviceId")))
        result = tracking.track_diagnostic(image, frame.image, config)
        age = time.time() - frame.ts
        if age > 0.8:
            raise ValueError("定位画面已过期，请重试")
        metadata = {"diagnostics": result.diagnostics, "frameTs": frame.ts, "frameAgeMs": age * 1000}
        found = result.pose
        observed = ({"found": False, "reason": result.reason, **metadata} if found is None else
                    {"found": True, "x": found.x, "y": found.y, "score": found.score, **metadata})
        localization_diagnostics.record_probe(require_str(params, "id"), config, frame, image, observed)
        return observed

    @server.method("nav.follow.status")
    def status(params: dict[str, Any]) -> dict[str, Any]:
        run = runtime.get(require_str(params, "runId"))
        run.heartbeat()
        return run.snapshot()

    @server.method("nav.follow.stop")
    def stop(params: dict[str, Any]) -> dict[str, Any]:
        return runtime.get(require_str(params, "runId")).stop()

    @server.method("nav.follow.pause")
    def pause(params: dict[str, Any]) -> dict[str, Any]:
        paused = params.get("paused")
        if not isinstance(paused, bool):
            raise ValueError("paused 必须是布尔值")
        return runtime.get(require_str(params, "runId")).set_paused(paused)
