"""Android 无线调试 RPC：`device.wireless.scan / connect / pair / enable`。

逻辑在 `devices/wireless.py`；这里只做参数校验并转过去（CONVENTIONS §11.3）。
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from ..devices import wireless
from ..protocol import (
    METHOD_DEVICE_WIRELESS_CONNECT,
    METHOD_DEVICE_WIRELESS_ENABLE,
    METHOD_DEVICE_WIRELESS_PAIR,
    METHOD_DEVICE_WIRELESS_SCAN,
)
from .params import require_str

if TYPE_CHECKING:  # 避免与 stdio 循环导入
    from .stdio import RpcServer


def register(server: RpcServer) -> None:
    @server.method(METHOD_DEVICE_WIRELESS_SCAN)
    def _scan(_params: dict[str, Any]) -> dict[str, Any]:
        """列出 mDNS 广播的无线调试服务；adb 太旧时返回 supported=false。"""
        return wireless.scan()

    @server.method(METHOD_DEVICE_WIRELESS_CONNECT)
    def _connect(params: dict[str, Any]) -> dict[str, Any]:
        return wireless.connect(require_str(params, "address"))

    @server.method(METHOD_DEVICE_WIRELESS_PAIR)
    def _pair(params: dict[str, Any]) -> dict[str, Any]:
        return wireless.pair(require_str(params, "address"), require_str(params, "code"))

    @server.method(METHOD_DEVICE_WIRELESS_ENABLE)
    def _enable(params: dict[str, Any]) -> dict[str, Any]:
        port = params.get("port", 5555)
        if isinstance(port, bool) or not isinstance(port, int):
            raise ValueError("port 需要整数")
        return wireless.enable(require_str(params, "serial"), port)
