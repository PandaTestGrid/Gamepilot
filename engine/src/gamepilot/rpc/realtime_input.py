"""Realtime manual input domain: strict validation, session-owned lifecycle, scrcpy only."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from ..protocol import (
    METHOD_DEVICE_CLIPBOARD_COPY,
    METHOD_DEVICE_INPUT,
    METHOD_DEVICE_RELEASE,
    METHOD_DEVICE_SCREEN_POWER,
)
from ..sessions.input import validate_realtime_input
from .params import require_str

if TYPE_CHECKING:
    from .session import SessionManager
    from .stdio import RpcServer


def _device_id(params: dict[str, Any]) -> str:
    device_id = require_str(params, "deviceId")
    if not device_id.strip() or device_id != device_id.strip():
        raise ValueError("deviceId 必须是非空、无首尾空白的设备 identity")
    return device_id


def _android_controller(session: Any, method: str) -> Any:
    if session._stop.is_set():
        raise RuntimeError("会话已关闭")
    controller = session.controller
    if (
        str(getattr(controller, "scheme", "")).lower() != "android"
        or getattr(controller, "channel", None) != "scrcpy"
        or not callable(getattr(controller, method, None))
    ):
        raise RuntimeError("仅支持 Android scrcpy 控制通道；当前平台或通道不支持")
    return controller


def register(server: RpcServer, manager: SessionManager) -> None:
    @server.method(METHOD_DEVICE_CLIPBOARD_COPY)
    def _copy(params: dict[str, Any]) -> dict[str, Any]:
        if params.keys() != {"deviceId"}:
            raise ValueError("device.clipboard.copy 需要且仅接受 deviceId")
        session = manager.get(_device_id(params))
        with session._input_lock:
            controller = _android_controller(session, "clipboard_copy")
        # GET has a bounded, transport-owned receive lock. Never hold session or
        # input locks while awaiting the reply: stop must be able to close it.
        text = controller.clipboard_copy()
        if session._stop.is_set() or session.controller is not controller:
            raise RuntimeError("会话已关闭或设备已更换")
        if not isinstance(text, str):
            raise RuntimeError("scrcpy 剪贴板响应不是字符串")
        return {"text": text}

    @server.method(METHOD_DEVICE_SCREEN_POWER)
    def _screen_power(params: dict[str, Any]) -> dict[str, Any]:
        if params.keys() != {"deviceId", "on"} or type(params.get("on")) is not bool:
            raise ValueError("device.screenPower 需要且仅接受 deviceId/on，on 必须是布尔值")
        session = manager.get(_device_id(params))
        with session._input_lock:
            _android_controller(session, "screen_power").screen_power(params["on"])
        return {"ok": True}

    @server.method(METHOD_DEVICE_INPUT)
    def _input(params: dict[str, Any]) -> dict[str, Any]:
        if params.keys() != {"deviceId", "owner", "event"}:
            raise ValueError("device.input 需要且仅接受 deviceId/owner/event")
        device_id = _device_id(params)
        owner, event = validate_realtime_input(params.get("owner"), params.get("event"))
        manager.get(device_id).realtime_input(owner, event)
        return {"ok": True}

    @server.method(METHOD_DEVICE_RELEASE)
    def _release(params: dict[str, Any]) -> dict[str, Any]:
        """释放该设备所有实时输入 owner 的触点/按键（卡键兜底）。"""
        if params.keys() != {"deviceId"}:
            raise ValueError("device.release 需要且仅接受 deviceId")
        manager.get(_device_id(params)).release_realtime()
        return {"ok": True}
