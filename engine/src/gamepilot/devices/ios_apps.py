"""Read-only installation-proxy enumeration on an independent usbmux connection.

Never borrow the controller's RSD/HID loop or lockdown handles: enumeration and
its cleanup must not interrupt an existing capture/control tunnel.
"""

from __future__ import annotations

import asyncio
import logging
from typing import Any

from .ios_tunnel import _run_isolated

logger = logging.getLogger(__name__)
APPS_TIMEOUT = 30.0
CLOSE_TIMEOUT = 2.0


def normalize_apps(records: Any) -> list[dict[str, str]]:
    """Keep the device.apps shape; packageName is the iOS bundle identifier."""
    if not isinstance(records, dict):
        raise RuntimeError("iOS installation_proxy 未返回有效应用列表")
    apps = []
    for bundle_id, info in records.items():
        if not isinstance(bundle_id, str) or not bundle_id.strip() or not isinstance(info, dict):
            raise RuntimeError("iOS installation_proxy 应用信息无效")
        name = next(
            (value.strip() for key in ("CFBundleDisplayName", "CFBundleName")
             if isinstance(value := info.get(key), str) and value.strip()),
            bundle_id,
        )
        apps.append({"packageName": bundle_id, "name": name})
    return sorted(apps, key=lambda app: (app["name"].casefold(), app["packageName"]))


async def _close(resource: Any) -> None:
    # Cleanup failure must not hide the original query error or skip the other
    # owned connection. Each close has its own budget, also after cancellation.
    try:
        await asyncio.wait_for(resource.close(), timeout=CLOSE_TIMEOUT)
    except (Exception, asyncio.CancelledError):
        logger.warning("关闭 iOS 应用枚举连接失败", exc_info=True)


async def _read_apps(udid: str) -> list[dict[str, str]]:
    from pymobiledevice3.lockdown import create_using_usbmux
    from pymobiledevice3.services.installation_proxy import InstallationProxyService

    lockdown = None
    service = None
    try:
        async with asyncio.timeout(APPS_TIMEOUT):
            # This is an already-connected device. Do not initiate pairing or
            # prompt for trust as a side effect of reading the app picker.
            lockdown = await create_using_usbmux(serial=udid, autopair=False)
            service = InstallationProxyService(lockdown)
            return normalize_apps(await service.get_apps(application_type="Any"))
    finally:
        if service is not None:
            await _close(service)
        if lockdown is not None:
            await _close(lockdown)


def list_apps(controller: Any) -> list[dict[str, str]]:
    """Synchronous RPC bridge, safe even if the calling thread has a running loop."""
    udid = controller.udid
    if not isinstance(udid, str) or not udid.strip():
        raise ValueError("需要已连接且有 udid 的 iOS 设备")
    try:
        # Allow both closes to finish before the bridge's outer safety deadline.
        return _run_isolated(_read_apps(udid), timeout=APPS_TIMEOUT + 2 * CLOSE_TIMEOUT + 1)
    except TimeoutError as exc:
        raise RuntimeError("枚举 iOS 应用超时，请确认设备已解锁且信任此电脑") from exc
