"""macOS：借用系统 remoted 已经建好的 iPhone 隧道（不需要 root，不需要 Xcode）。

macOS 的 CoreDevice（remoted / remotepairingd）会自己给受信任、开了开发者模式的 iPhone 建隧道。
这条系统隧道在的时候，手机的 CoreDeviceProxy 会拒绝我们再建用户态隧道
（usbmux `Number: 3`，看起来像"锁屏被拒"），而且重启 App 也恢复不了。

所以 macOS 上优先向 remotepairingd 要这条系统隧道：
- 地址是内核可路由的，多个进程（平台画面 / 性能插件）可以同时用，不互相抢；
- USB / WiFi 由系统决定，手机走无线时这里同样能拿到；
- 拿不到时（非 macOS、系统没给）再退回用户态隧道。
"""

from __future__ import annotations

import contextlib
import logging
import sys
from typing import Any

logger = logging.getLogger("gamepilot.devices.ios_native")

#: 向 remotepairingd 要隧道的等待上限（系统隧道已在时一般 1 秒内返回）
NATIVE_OPEN_TIMEOUT = 20.0


def native_supported() -> bool:
    return sys.platform == "darwin"


async def open_native(udid: str) -> Any | None:
    """返回已打开的 `NativeRemotedTunnel`（有 `.rsd` / `aclose()`）；拿不到返回 None。"""
    if not native_supported():
        return None
    import asyncio

    try:
        from pymobiledevice3.remote.native_tunnel import NativeRemotedTunnel
    except ImportError:
        return None
    tunnel = NativeRemotedTunnel(serial=udid)
    try:
        await asyncio.wait_for(tunnel.aopen(), timeout=NATIVE_OPEN_TIMEOUT)
    except Exception as exc:
        logger.info("系统隧道不可用，改用用户态隧道: %s: %s", type(exc).__name__, exc)
        with contextlib.suppress(Exception):
            await tunnel.aclose()
        return None
    return tunnel
