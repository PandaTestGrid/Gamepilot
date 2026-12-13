"""Explicit local APK install RPC; registration is owned by the composition root."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from ..devices.android_apk import install_apk, validate_apk_path

if TYPE_CHECKING:
    from .session import SessionManager
    from .stdio import RpcServer


def register(server: RpcServer, manager: SessionManager) -> None:
    @server.method("device.apk.install")
    def _install(params: dict[str, Any]) -> dict[str, Any]:
        if params.keys() != {"deviceId", "path"}:
            raise ValueError("device.apk.install 需要且仅接受 deviceId/path")
        device_id = params["deviceId"]
        if not isinstance(device_id, str) or not device_id.strip() or device_id != device_id.strip():
            raise ValueError("deviceId 必须是非空、无首尾空白的设备 identity")
        path = validate_apk_path(params["path"])
        session = manager.get(device_id)
        # Snapshot only: an adb install can take minutes and must not block input
        # or session shutdown. This endpoint never creates/reconnects a session.
        with session._input_lock:
            if session._stop.is_set() or not session.started:
                raise RuntimeError("设备会话未连接或已关闭")
            controller = session.controller
        install_apk(controller, str(path))
        if session._stop.is_set() or not session.started or session.controller is not controller:
            raise RuntimeError("APK 安装期间设备会话已关闭或更换；请检查设备安装结果")
        return {"ok": True}
