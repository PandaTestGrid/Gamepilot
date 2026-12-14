"""Tool extension lifecycle and narrowly scoped extension SDK calls."""

from __future__ import annotations

import json
import logging
import threading
from typing import TYPE_CHECKING, Any

from ..core.extensions import EXTENSIONS
from ..core.extensions import registry as extension_registry
from ..core.extensions.perf import PERF_METHODS, PerfService
from ..core.extensions.vision_methods import VISION_METHODS
from ..protocol import (
    METHOD_EXTENSION_CALL,
    METHOD_EXTENSION_ENABLE,
    METHOD_EXTENSION_INSTALL,
    METHOD_EXTENSION_LIST,
    METHOD_EXTENSION_PANEL,
    METHOD_EXTENSION_REGISTRY,
    METHOD_EXTENSION_REGISTRY_INSTALL,
    METHOD_EXTENSION_REMOVE,
    METHOD_EXTENSION_ROLLBACK,
    NOTIFY_EXTENSION_PROGRESS,
)
from .params import require_str

if TYPE_CHECKING:
    from .stdio import RpcServer

logger = logging.getLogger("gamepilot.rpc.extensions")
_INSTALL_LOCK = threading.Lock()
MAX_CALL_BYTES = 1024 * 1024


def register(server: RpcServer, vision_provider=None, input_provider=None) -> None:
    if vision_provider is not None:
        EXTENSIONS.configure_vision(vision_provider)
    if input_provider is not None:
        EXTENSIONS.configure_input(input_provider)
    EXTENSIONS.configure_perf(PerfService())

    @server.method(METHOD_EXTENSION_LIST)
    def list_extensions(_params: dict[str, Any]) -> dict[str, Any]:
        return EXTENSIONS.list()

    @server.method(METHOD_EXTENSION_INSTALL)
    def install_extension(params: dict[str, Any]) -> dict[str, Any]:
        source = require_str(params, "source")
        if not _INSTALL_LOCK.acquire(blocking=False):
            raise ValueError("扩展正在安装")

        def progress(payload: dict[str, Any]) -> None:
            server.notify(NOTIFY_EXTENSION_PROGRESS, payload)

        def install() -> None:
            try:
                EXTENSIONS.install(source, callback=progress)
                progress({"state": "ready", "stage": "安装完成", "progress": 100})
            except Exception as exc:
                logger.exception("Extension install failed")
                progress({"state": "error", "stage": "安装失败", "progress": 0, "error": str(exc)})
            finally:
                _INSTALL_LOCK.release()

        threading.Thread(target=install, name="extension-install", daemon=True).start()
        return {"accepted": True}

    @server.method(METHOD_EXTENSION_REGISTRY)
    def extension_registry_index(_params: dict[str, Any]) -> dict[str, Any]:
        return extension_registry.fetch_index()

    @server.method(METHOD_EXTENSION_REGISTRY_INSTALL)
    def install_extension_from_registry(params: dict[str, Any]) -> dict[str, Any]:
        extension_id = require_str(params, "id")
        if not _INSTALL_LOCK.acquire(blocking=False):
            raise ValueError("扩展正在安装")

        def progress(payload: dict[str, Any]) -> None:
            server.notify(NOTIFY_EXTENSION_PROGRESS, payload)

        def install() -> None:
            try:
                extension_registry.install(extension_id, callback=progress)
                progress({"state": "ready", "stage": "安装完成", "progress": 100})
            except Exception as exc:
                logger.exception("Extension registry install failed")
                progress({"state": "error", "stage": "安装失败", "progress": 0, "error": str(exc)})
            finally:
                _INSTALL_LOCK.release()

        threading.Thread(target=install, name="extension-registry-install", daemon=True).start()
        return {"accepted": True}

    @server.method(METHOD_EXTENSION_REMOVE)
    def remove_extension(params: dict[str, Any]) -> dict[str, Any]:
        EXTENSIONS.remove(require_str(params, "id"))
        return {"removed": True}

    @server.method(METHOD_EXTENSION_ROLLBACK)
    def rollback_extension(params: dict[str, Any]) -> dict[str, Any]:
        if not _INSTALL_LOCK.acquire(blocking=False):
            raise ValueError("扩展正在安装")
        try:
            return EXTENSIONS.rollback(require_str(params, "id"))
        finally:
            _INSTALL_LOCK.release()

    @server.method(METHOD_EXTENSION_ENABLE)
    def enable_extension(params: dict[str, Any]) -> dict[str, Any]:
        enabled = params.get("enabled")
        if type(enabled) is not bool:
            raise ValueError("enabled 必须是布尔值")
        EXTENSIONS.set_enabled(require_str(params, "id"), enabled)
        return {"enabled": enabled}

    @server.method(METHOD_EXTENSION_PANEL)
    def read_panel(params: dict[str, Any]) -> dict[str, Any]:
        return EXTENSIONS.read_panel(require_str(params, "id"), require_str(params, "panel"))

    @server.method(METHOD_EXTENSION_CALL)
    def call_extension(params: dict[str, Any]) -> dict[str, Any]:
        extension_id = require_str(params, "id")
        method = require_str(params, "method")
        payload = params.get("params", {})
        if not isinstance(payload, dict):
            raise ValueError("扩展参数必须是对象")
        if len(json.dumps(payload, allow_nan=False).encode("utf-8")) > MAX_CALL_BYTES:
            raise ValueError("扩展参数超过 1 MiB")
        if method in VISION_METHODS:
            return EXTENSIONS.vision(extension_id, method, payload, threading.Event())
        if method in PERF_METHODS:
            return EXTENSIONS.perf(extension_id, method, payload, threading.Event())
        if method == "device.tap":
            return EXTENSIONS.device(extension_id, method, payload, threading.Event())
        if method == "model.infer":
            value = payload.get("input")
            if not isinstance(value, dict):
                raise ValueError("模型输入必须是 JSON 对象")
            timeout = payload.get("timeout_ms", 10000)
            if type(timeout) is not int or not 100 <= timeout <= 60000:
                raise ValueError("推理超时必须为100–60000毫秒")
            return EXTENSIONS.infer(extension_id, value, timeout, threading.Event())
        if method == "storage.get":
            return {"value": EXTENSIONS.get_config(extension_id)}
        if method == "storage.set":
            EXTENSIONS.set_config(extension_id, payload.get("value"))
            return {"saved": True}
        raise ValueError("扩展未提供此宿主方法")

