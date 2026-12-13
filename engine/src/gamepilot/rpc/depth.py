"""深度估计域 RPC：`depth.status` / `depth.model.add` / `depth.estimate`。

无设备依赖：图片由前端以 data URL 传入。对 `SessionManager` / `RpcServer`
只在 `TYPE_CHECKING` 下 import 注解，避免 rpc 包内循环 import。
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from ..core import depth_estimate, depth_worker
from ..protocol import METHOD_DEPTH_ESTIMATE, METHOD_DEPTH_MODEL_ADD, METHOD_DEPTH_STATUS
from .params import optional_str, require_str

if TYPE_CHECKING:  # 避免循环导入
    from .session import SessionManager
    from .stdio import RpcServer


def register(server: RpcServer, manager: SessionManager | None) -> None:
    @server.method(METHOD_DEPTH_STATUS)
    def status(params: dict[str, Any]) -> dict[str, Any]:
        return depth_estimate.status()

    @server.method(METHOD_DEPTH_MODEL_ADD)
    def add_model(params: dict[str, Any]) -> dict[str, Any]:
        name = depth_estimate.import_model(require_str(params, "path"))
        return {"added": name, **depth_estimate.status()}

    @server.method("depth.release")
    def release(params: dict[str, Any]) -> dict[str, Any]:
        depth_worker._worker.close()
        return {"released": True}

    @server.method(METHOD_DEPTH_ESTIMATE)
    def estimate(params: dict[str, Any]) -> dict[str, Any]:
        avoidance = params.get("avoidance")
        if avoidance is not None:
            from ..core.depth_avoidance import validate_config

            avoidance = validate_config(avoidance)
        output_format = depth_estimate.validate_output_format(params.get("outputFormat", "float32"))
        backend = depth_estimate.validate_backend(params.get("backend", "cpu"))
        max_width = params.get("maxWidth", 320)
        if isinstance(max_width, bool) or not isinstance(max_width, (int, float)):
            raise ValueError("maxWidth 必须是数字")
        return depth_worker.estimate_isolated(
            require_str(params, "image"),
            model=optional_str(params, "model"),
            max_width=int(max_width),
            input_size=params.get("inputSize"),
            **({"backend": backend} if backend != "cpu" else {}),
            **({"output_format": output_format} if output_format != "float32" else {}),
            **({"avoidance": avoidance} if avoidance is not None else {}),
        )
