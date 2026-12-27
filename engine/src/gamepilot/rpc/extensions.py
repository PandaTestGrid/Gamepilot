"""Installed extension lifecycle and runtime RPC."""

from __future__ import annotations

import logging
import threading
from typing import TYPE_CHECKING, Any

from ..core.extensions import EXTENSIONS
from ..core.extensions import registry as extension_registry
from ..core.extensions.archive import current_platform
from ..core.extensions.authoring import create_python_extension
from ..protocol import (
    METHOD_EXTENSION_ACTION,
    METHOD_EXTENSION_COMMAND,
    METHOD_EXTENSION_CREATE,
    METHOD_EXTENSION_ENABLE,
    METHOD_EXTENSION_INSTALL,
    METHOD_EXTENSION_INVOKE,
    METHOD_EXTENSION_LIST,
    METHOD_EXTENSION_REGISTRY,
    METHOD_EXTENSION_REGISTRY_INSTALL,
    METHOD_EXTENSION_REMOVE,
    METHOD_EXTENSION_ROLLBACK,
    METHOD_EXTENSION_VIEW,
    NOTIFY_EXTENSION_PROGRESS,
)
from .params import require_str

if TYPE_CHECKING:
    from .stdio import RpcServer

logger = logging.getLogger("gamepilot.rpc.extensions")
_INSTALL_LOCK = threading.Lock()


def register(
    server: RpcServer,
    manager: Any = None,
    vision_provider: Any = None,
    input_provider: Any = None,
) -> None:
    EXTENSIONS.bind(server, sessions=manager, vision=vision_provider, input_service=input_provider)

    @server.method(METHOD_EXTENSION_LIST)
    def list_extensions(_params: dict[str, Any]) -> dict[str, Any]:
        return EXTENSIONS.list()

    @server.method(METHOD_EXTENSION_CREATE)
    def create_extension(params: dict[str, Any]) -> dict[str, Any]:
        if not _INSTALL_LOCK.acquire(blocking=False):
            raise ValueError("扩展正在安装")
        try:
            return create_python_extension(EXTENSIONS, params)
        finally:
            _INSTALL_LOCK.release()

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
        index = extension_registry.fetch_index()
        index["platform"] = current_platform()
        return index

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
        return EXTENSIONS.remove(require_str(params, "id"))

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
        return EXTENSIONS.set_enabled(require_str(params, "id"), enabled)

    @server.method(METHOD_EXTENSION_COMMAND)
    def run_command(params: dict[str, Any]) -> dict[str, Any]:
        result = EXTENSIONS.command(
            require_str(params, "id"),
            require_str(params, "command"),
            params.get("args"),
        )
        return {"result": result}

    @server.method(METHOD_EXTENSION_VIEW)
    def render_view(params: dict[str, Any]) -> dict[str, Any]:
        return EXTENSIONS.view(
            require_str(params, "id"),
            require_str(params, "view"),
            params.get("state"),
        )

    @server.method(METHOD_EXTENSION_ACTION)
    def run_view_action(params: dict[str, Any]) -> dict[str, Any]:
        return EXTENSIONS.action(
            require_str(params, "id"),
            require_str(params, "view"),
            require_str(params, "action"),
            params.get("values"),
            params.get("state"),
        )

    @server.method(METHOD_EXTENSION_INVOKE)
    def invoke_runtime(params: dict[str, Any]) -> dict[str, Any]:
        result = EXTENSIONS.invoke(
            require_str(params, "id"),
            require_str(params, "method"),
            params.get("params"),
        )
        return {"result": result}

    threading.Thread(target=EXTENSIONS.activate_startup, name="extension-startup", daemon=True).start()
