"""Route preview RPC: plan one frame with exactly the code that later steers the run."""
from __future__ import annotations

import math
import time
from concurrent.futures import ThreadPoolExecutor
from typing import TYPE_CHECKING, Any

from ..core.image_codec import decode_frame_data_url
from ..nav.follow_avoidance import validate_config
from ..nav.route_follow_config import parse_route_follow
from ..nav.route_follow_sensors import make_sense
from ..nav.route_frame import plan_frame, route_view
from .params import require_str

if TYPE_CHECKING:
    from .session import SessionManager
    from .stdio import RpcServer

_ALLOWED = {"image", "routeFollow", "avoidance", "previousGoal"}


def _goal(value: Any) -> tuple[float, float] | None:
    if value is None:
        return None
    if (not isinstance(value, (list, tuple)) or len(value) != 2
            or any(isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v) for v in value)):
        raise ValueError("previousGoal 必须是 [x,y]")
    return float(value[0]), float(value[1])


def register(server: RpcServer, manager: SessionManager | None = None) -> None:
    # Its own pair of threads: the preview must never queue behind a run's sensing.
    pool = ThreadPoolExecutor(max_workers=2, thread_name_prefix="route-preview")

    @server.method("nav.route.preview")
    def preview(params: dict[str, Any]) -> dict[str, Any]:
        if set(params) - _ALLOWED:
            raise ValueError("nav.route.preview 包含未知参数")
        image = decode_frame_data_url(require_str(params, "image"))
        if image is None:
            raise ValueError("image 必须是有效图片 data URL")
        route = parse_route_follow(params.get("routeFollow"))
        if params.get("avoidance") is None:
            raise ValueError("avoidance 必须配置")
        avoidance = validate_config(params["avoidance"])
        started = time.perf_counter()
        sense = make_sense(pool, backend=avoidance["backend"], avoidance=avoidance["config"],
                           segmentation=route["segmentation"], target_id="route-preview")
        planned = plan_frame(image, sense=sense, plan=None, route=route, avoidance=avoidance,
                             previous_goal=_goal(params.get("previousGoal")))
        return route_view(planned, command=(0.0, 0.0), age_ms=0,
                          latency_ms=round((time.perf_counter() - started) * 1000), cycle_ms=None, control=None)
