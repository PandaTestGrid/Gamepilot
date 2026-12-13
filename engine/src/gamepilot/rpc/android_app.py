"""Launch an Android app through the existing screen's scrcpy controller."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from ..devices.android import AndroidController
from ..devices.android_virtual_display import package_name
from ..protocol import METHOD_DEVICE_APP_START

if TYPE_CHECKING:
    from .session import SessionManager
    from .stdio import RpcServer


def register(server: RpcServer, manager: SessionManager) -> None:
    @server.method(METHOD_DEVICE_APP_START)
    def start(params: dict[str, Any]) -> dict[str, Any]:
        if params.keys() != {"deviceId", "packageName"}:
            raise ValueError("device.app.start 需要且仅接受 deviceId/packageName")
        device_id = params["deviceId"]
        if not isinstance(device_id, str) or not device_id.strip() or device_id != device_id.strip():
            raise ValueError("deviceId 必须是非空、无首尾空白的设备 identity")
        package = package_name(params["packageName"])
        session = manager.get(device_id)
        with session._input_lock:
            controller = session.controller
            if not isinstance(controller, AndroidController) or not controller.serial:
                raise ValueError("需要已连接且有 serial 的 Android 设备")
            channel = controller._scrcpy
            if session._stop.is_set() or not session.started or not controller._connected:
                raise RuntimeError("设备会话未连接或已关闭")
            if channel is None or not channel.alive:
                raise RuntimeError("scrcpy 控制通道未就绪")
            # START_APP is interpreted by this server's official Controller using
            # its current display; never reconnect or fall back to adb am start.
            channel.start_application(package)
        return {"ok": True}
