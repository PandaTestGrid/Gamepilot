"""iOS 17+ USB 采集改用 pymobiledevice3 的 userspace 隧道（无需 sudo）。

HappyPerf 上游默认拉起 `HappyIOSTunnel`（TunneldRunner）走内核 utun；macOS 上该
守护进程需要管理员权限，普通用户会直接报「隧道未就绪」。这里在组件进程内用
`UserspaceRsdTunnel` 建隧道，把 RSD 对象直接交给 HappyPerf 的采集协程，从而绕开
外部守护进程。仅改组件，不改上游源码。

约束：pmd3 的 userspace 隧道是进程级单例，一次只能一台设备；采集协程结束时关闭。
"""

from __future__ import annotations

import asyncio
import sys

_PATCHED = False
_TUNNEL = None
_LOOP = None


def _reset_pmd_state() -> None:
    """清掉 pmd3 的进程级隧道单例标记，避免下一次 aopen 被“已激活”挡住。"""
    module = sys.modules.get("pymobiledevice3.remote.userspace_tunnel")
    if module is not None:
        try:
            vars(module)["_active_tunnel"] = None
            vars(module)["USERSPACE_ACTIVE"] = False
        except Exception:
            pass
    try:
        from pymobiledevice3.remote import tunnel_service

        tunnel_service.USE_USERSPACE_TUNNEL = False
    except Exception:
        pass


async def _close_current() -> None:
    global _TUNNEL, _LOOP
    tunnel, loop = _TUNNEL, _LOOP
    _TUNNEL = None
    _LOOP = None
    if tunnel is not None:
        try:
            await tunnel.aclose()
        except Exception:
            pass
    _reset_pmd_state()
    if loop is not None and loop.is_running():
        # 让 aclose 里创建的收尾任务有机会跑完。
        await asyncio.sleep(0)


def close_current_sync(timeout: float = 15.0) -> None:
    """宿主停止/关闭时兜底：把隧道和 pmd3 的全局状态清干净。"""
    global _TUNNEL, _LOOP
    tunnel, loop = _TUNNEL, _LOOP
    _TUNNEL = None
    _LOOP = None
    if tunnel is not None:
        if loop is not None and loop.is_running():
            try:
                future = asyncio.run_coroutine_threadsafe(tunnel.aclose(), loop)
                future.result(timeout=timeout)
            except Exception:
                pass
        else:
            try:
                asyncio.run(tunnel.aclose())
            except Exception:
                pass
    _reset_pmd_state()


async def _open_system_tunnel(udid: str):
    try:
        from pymobiledevice3.remote.native_tunnel import NativeRemotedTunnel
    except ImportError:
        return None
    tunnel = NativeRemotedTunnel(serial=udid)
    try:
        await asyncio.wait_for(tunnel.aopen(), timeout=20.0)
    except Exception:
        try:
            await tunnel.aclose()
        except Exception:
            pass
        return None
    return tunnel


def install() -> None:
    global _PATCHED
    if _PATCHED or sys.platform != "darwin":
        return

    import devices.ios.tunnel as tunnel_mod
    from devices.ios import IOSAdapter

    # HappyPerf 的 _attach_usb_rsd 只为拿 RSD 地址；真正连接由下面的 _connect_service_provider 建隧道。
    tunnel_mod.ensure_tunnel = lambda device_id: True
    tunnel_mod.get_rsd_address = lambda device_id: ("127.0.0.1", 0)

    original_connect = IOSAdapter._connect_service_provider
    original_collect = IOSAdapter._async_collect

    async def connect_userspace(self):
        global _TUNNEL, _LOOP
        from pymobiledevice3.remote.userspace_tunnel import UserspaceRsdTunnel

        # 每次连接都从干净状态开始：先关掉上一条（即使上一次 stop 没走到 finally）。
        await _close_current()
        if not self._rsd_address or self._wants_wifi_lockdown():
            return await original_connect(self)
        # 优先借用 macOS 系统（remoted）已有的隧道：平台画面同时在用也不冲突，
        # USB / 无线由系统决定；拿不到再退回用户态隧道。
        tunnel = await _open_system_tunnel(str(self.device_id))
        if tunnel is not None:
            rsd = tunnel.rsd
        else:
            tunnel = UserspaceRsdTunnel(serial=str(self.device_id))
            try:
                rsd = await tunnel.aopen()
            except Exception:
                _reset_pmd_state()
                raise
        _TUNNEL, _LOOP = tunnel, asyncio.get_running_loop()
        self._rsd_address = rsd.service.address
        return rsd

    async def collect_with_tunnel(self):
        await _close_current()
        try:
            return await original_collect(self)
        finally:
            provider = getattr(self, "_service_provider", None)
            if provider is not None:
                try:
                    close = getattr(provider, "close", None) or getattr(provider, "aclose", None)
                    if close is not None:
                        result = close()
                        if asyncio.iscoroutine(result):
                            await result
                except Exception:
                    pass
            await _close_current()

    IOSAdapter._connect_service_provider = connect_userspace
    IOSAdapter._async_collect = collect_with_tunnel
    _PATCHED = True
