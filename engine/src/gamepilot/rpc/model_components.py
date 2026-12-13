"""Installed model component management RPC; installation never blocks the transport."""

from __future__ import annotations

import logging
import threading
from typing import TYPE_CHECKING, Any

from ..core.model_components import MODEL_COMPONENTS
from ..protocol import (
    METHOD_MODEL_COMPONENT_INSTALL,
    METHOD_MODEL_COMPONENT_LIST,
    METHOD_MODEL_COMPONENT_REMOVE,
    METHOD_MODEL_COMPONENT_STOP,
    NOTIFY_MODEL_COMPONENT_PROGRESS,
)
from .params import require_str

if TYPE_CHECKING:
    from .stdio import RpcServer

logger = logging.getLogger("gamepilot.rpc.model_components")
_INSTALL_LOCK = threading.Lock()


def register(server: RpcServer) -> None:
    @server.method(METHOD_MODEL_COMPONENT_LIST)
    def list_components(_params: dict[str, Any]) -> dict[str, Any]:
        return MODEL_COMPONENTS.list()

    @server.method(METHOD_MODEL_COMPONENT_INSTALL)
    def install_component(params: dict[str, Any]) -> dict[str, Any]:
        source = require_str(params, "source")
        if not _INSTALL_LOCK.acquire(blocking=False):
            raise ValueError("模型组件正在安装")

        def progress(payload: dict[str, Any]) -> None:
            server.notify(NOTIFY_MODEL_COMPONENT_PROGRESS, payload)

        def install() -> None:
            try:
                MODEL_COMPONENTS.install(source, callback=progress)
                progress({"state": "ready", "progress": 100, "stage": "安装完成"})
            except Exception as exc:
                logger.exception("Model component installation failed")
                progress({"state": "error", "progress": 0, "stage": "安装失败", "error": str(exc)})
            finally:
                _INSTALL_LOCK.release()

        threading.Thread(target=install, name="model-component-install", daemon=True).start()
        return {"accepted": True}

    @server.method(METHOD_MODEL_COMPONENT_REMOVE)
    def remove_component(params: dict[str, Any]) -> dict[str, Any]:
        MODEL_COMPONENTS.remove(require_str(params, "id"))
        return {"removed": True}

    @server.method(METHOD_MODEL_COMPONENT_STOP)
    def stop_component(params: dict[str, Any]) -> dict[str, Any]:
        MODEL_COMPONENTS.stop(require_str(params, "id"))
        return {"stopped": True}
