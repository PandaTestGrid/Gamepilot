"""Device app enumeration and Android-only display/touch utilities."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from ..devices.adb_server import ADB_SERVER_LOCK
from ..devices.android import AndroidController
from ..devices.android_show_touches import get_show_touches, set_show_touches
from ..devices.android_virtual_display import list_apps, make_uri
from ..devices.ios import IosController
from ..devices.ios_apps import list_apps as list_ios_apps
from ..devices.ios_worker import IosWorkerController
from ..protocol import (
    METHOD_DEVICE_APPS,
    METHOD_DEVICE_SHOW_TOUCHES_GET,
    METHOD_DEVICE_SHOW_TOUCHES_SET,
    METHOD_DEVICE_VIRTUAL_DISPLAY_CREATE,
)
from .params import require_str

if TYPE_CHECKING:
    from .session import SessionManager
    from .stdio import RpcServer


def register(server: RpcServer, manager: SessionManager) -> None:
    def android(params: dict[str, Any]) -> AndroidController:
        device_id = require_str(params, "deviceId")
        if not device_id.strip() or device_id != device_id.strip():
            raise ValueError("deviceId 必须是非空、无首尾空白的设备 identity")
        return android_controller(manager.get(device_id))

    def android_controller(session: Any) -> AndroidController:
        controller = session.controller
        if not isinstance(controller, AndroidController) or not controller.serial:
            raise ValueError("需要已连接且有 serial 的 Android 设备")
        if session._stop.is_set() or not session.started or not controller._connected:
            raise RuntimeError("设备会话未连接或已关闭")
        return controller

    @server.method(METHOD_DEVICE_APPS)
    def apps(params: dict[str, Any]) -> dict[str, Any]:
        if params.keys() != {"deviceId"}:
            raise ValueError("device.apps 需要且仅接受 deviceId")
        device_id = require_str(params, "deviceId")
        if not device_id.strip() or device_id != device_id.strip():
            raise ValueError("deviceId 必须是非空、无首尾空白的设备 identity")
        session = manager.get(device_id)
        controller = session.controller
        if isinstance(controller, (IosController, IosWorkerController)):
            if not controller.udid:
                raise ValueError("需要已连接且有 udid 的 iOS 设备")
            if session._stop.is_set() or not session.started or not controller._connected:
                raise RuntimeError("设备会话未连接或已关闭")
            return {"apps": list_ios_apps(controller)}
        with ADB_SERVER_LOCK:
            return {"apps": list_apps(android_controller(session))}

    @server.method(METHOD_DEVICE_SHOW_TOUCHES_GET)
    def show_touches_get(params: dict[str, Any]) -> dict[str, Any]:
        if params.keys() != {"deviceId"}:
            raise ValueError("device.showTouches.get 需要且仅接受 deviceId")
        with ADB_SERVER_LOCK:
            return {"enabled": get_show_touches(android(params))}

    @server.method(METHOD_DEVICE_SHOW_TOUCHES_SET)
    def show_touches_set(params: dict[str, Any]) -> dict[str, Any]:
        if params.keys() != {"deviceId", "enabled"} or type(params.get("enabled")) is not bool:
            raise ValueError("device.showTouches.set 需要且仅接受 deviceId 和布尔值 enabled")
        with ADB_SERVER_LOCK:
            enabled = set_show_touches(android(params), params["enabled"])
            return {"ok": True, "enabled": enabled}

    @server.method(METHOD_DEVICE_VIRTUAL_DISPLAY_CREATE)
    def create(params: dict[str, Any]) -> dict[str, Any]:
        if params.keys() != {"deviceId", "width", "height", "dpi", "packageName"}:
            raise ValueError("device.virtualDisplay.create 需要且仅接受 deviceId/width/height/dpi/packageName")
        with ADB_SERVER_LOCK:
            controller = android(params)
            uri = make_uri(
                controller.serial,
                params.get("width"),
                params.get("height"),
                params.get("dpi"),
                params.get("packageName"),
            )
            # Standard lifecycle, first-frame verification, and connected/failed notifications.
            session = manager.connect(uri)
            return {"deviceId": session.device_id, "uri": uri}
