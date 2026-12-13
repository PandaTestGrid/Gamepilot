"""Serialized policy navigation skills, reusing native planning and FollowRun safety."""
from __future__ import annotations

import copy
import math
import threading
import time
import uuid
from collections.abc import Callable
from typing import Any

from . import model, store, tracking, walkability, walkability_route
from .follow_config import parse_request
from .follow_runtime import STALE_SECONDS, FollowRun, latest_frame
from .policy_facing_config import validate_facing
from .walkability_ops import integer


def parse_config(raw: object) -> dict[str, Any]:
    """Pure schema validation; no session, filesystem or controller access."""
    if not isinstance(raw, dict):
        raise ValueError("导航动作必须是对象")
    kind = raw.get("type")
    required = {"type", "map_id", "tracking", "timeout_ms"}
    optional: set[str] = set()
    if kind == "nav_move_to":
        required |= {"waypoint_id", "joystick", "follow", "calibrated"}
        optional = {"facing", "margin", "grid_size"}
    elif kind != "nav_locate":
        raise ValueError("未知导航动作")
    if not required <= raw.keys() or raw.keys() - required - optional:
        raise ValueError("导航动作字段缺失或包含未知字段")
    if not model.is_valid_map_id(raw["map_id"]):
        raise ValueError("无效的地图 id")
    if type(raw["timeout_ms"]) is not int:
        raise ValueError("timeout_ms 必须是整数")
    integer(raw["timeout_ms"], "timeout_ms", 1, 600_000)
    tracking.TrackingConfig.from_dict(raw["tracking"])
    if kind == "nav_move_to":
        if not isinstance(raw["waypoint_id"], str) or not raw["waypoint_id"].strip():
            raise ValueError("waypoint_id 必须为非空字符串")
        integer(raw.get("margin", 0), "margin", 0, 64)
        integer(raw.get("grid_size", 1), "grid_size", 1, 32)
        if not isinstance(raw["joystick"], dict) or set(raw["joystick"]) != {"center", "radius"}:
            raise ValueError("joystick 必须包含 center/radius 且无未知字段")
        if not isinstance(raw["follow"], dict):
            raise ValueError("follow 必须是对象")
        if "facing" in raw:
            validate_facing(raw["facing"])
        # Validate all controls/calibration before loading a map or creating authority.
        parse_request({**raw, "route": [[0, 0], [1, 1]]}, 2, 2)
    return copy.deepcopy(raw)


class PolicyNavigationTasks:
    def __init__(self, session: Any, *, generation: object, is_current: Callable[[], bool]) -> None:
        self.session, self.generation, self.is_current = session, generation, is_current

    def execute(self, raw_config: dict[str, Any], cancel_event: threading.Event) -> None:
        config = parse_config(raw_config)
        deadline = time.monotonic() + config["timeout_ms"] / 1000

        def current() -> None:
            if cancel_event.is_set() or not self.is_current() or self.session._stop.is_set():
                raise RuntimeError("策略导航已取消或运行身份过期")
            if time.monotonic() >= deadline:
                raise TimeoutError("策略导航超时")

        current()
        map_id = config["map_id"]
        with store._LOCK:
            navmap, image = store.load_map(map_id)
            waypoint = None
            if config["type"] == "nav_move_to":
                waypoint = next((point for point in navmap.waypoints if point.id == config["waypoint_id"]), None)
                if waypoint is None:
                    raise ValueError("导航路点不存在")
        # Localization is deliberately input-free (also on unsupported input channels).
        frame = latest_frame(self.session)
        found = tracking.track(image, frame.image, tracking.TrackingConfig.from_dict(config["tracking"]))
        current()
        if time.time() - frame.ts > STALE_SECONDS:
            raise ValueError("定位画面已过期")
        if found is None or not all(math.isfinite(v) for v in (found.x, found.y, found.score)):
            raise ValueError("定位丢失")
        if config["type"] == "nav_locate":
            return
        self.session._inputs._realtime_controller("touch")  # Capability preflight; no input.
        from ..sessions.policy_navigation_input import _PolicyNavigationInput
        from .motion_guard import motion_guard as make_motion_guard

        with store._LOCK:
            latest_map, _ = store.load_map(map_id)
            target = next((point for point in latest_map.waypoints if point.id == config["waypoint_id"]), None)
            if target is None or (target.x, target.y) != (waypoint.x, waypoint.y):
                raise ValueError("导航路点已变化")
            planned = walkability_route.plan(map_id, {
                "waypoints": [[round(found.x), round(found.y)], [target.x, target.y]],
                "margin": config.get("margin", 0), "gridSize": config.get("grid_size", 1),
            })
            # A same-cell route still needs two points for native validation.
            if len(planned["route"]) == 1:
                planned["route"] *= 2
            params = {**config, **planned}
            walkability_route.validate_follow(map_id, params)
            mask_guard = walkability.guard(map_id)
            motion_guard = make_motion_guard(map_id, params)
            request = parse_request(params, image.shape[1], image.shape[0])
            metadata_path = store.map_directory(map_id) / store.META_NAME
            metadata_stamp = metadata_path.stat()

        def safety() -> None:
            current()
            mask_guard()
            stamp = metadata_path.stat()
            if (stamp.st_mtime_ns, stamp.st_size, stamp.st_ino) != (
                    metadata_stamp.st_mtime_ns, metadata_stamp.st_size, metadata_stamp.st_ino):
                raise ValueError("导航地图或路点已变化")

        owner = "manual:" + str(uuid.uuid4())
        delegation = _PolicyNavigationInput(self.session, owner, self.generation,
                                             lambda: self.is_current() and time.monotonic() < deadline,
                                             cancel_event)
        run = FollowRun(self.session, self.session.device_id, image, request,
                        safety_guard=safety, motion_guard=motion_guard, _delegation=delegation)
        try:
            run.start()
            while run.active:
                current()
                run.heartbeat()
                cancel_event.wait(.02)
            state = run.snapshot()
            current()
            if state["state"] != "arrived" or state["releasePending"]:
                raise RuntimeError(state["error"] or f"导航未到达：{state['state']}")
        finally:
            stopped = False
            try:
                run.stop()
                stopped = True
            finally:
                # An unconfirmed child join poisons the input gate even without a hold.
                delegation.close(retain=not stopped)
