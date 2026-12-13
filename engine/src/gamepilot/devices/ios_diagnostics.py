"""Read-only diagnostics for missing iOS developer services."""

from __future__ import annotations

import asyncio
import logging

logger = logging.getLogger(__name__)


async def explain_missing_developer_service(udid: str, error: Exception) -> RuntimeError:
    """Only report developer mode as off when the device explicitly confirms it."""
    from pymobiledevice3.lockdown import create_using_usbmux

    async def query() -> bool:
        lockdown = await create_using_usbmux(serial=udid, autopair=False)
        async with lockdown:
            return await lockdown.get_developer_mode_status()

    try:
        status = await asyncio.wait_for(query(), timeout=5.0)
    except Exception:
        logger.warning("读取 iPhone 开发者模式状态失败", exc_info=True)
    else:
        if status is False:
            return RuntimeError(
                "iPhone 开发者模式未开启。请在「设置 → 隐私与安全性 → 开发者模式」开启，"
                "按提示重启并确认启用后重试；信任本机不能替代开发者模式。"
            )
        if status is True:
            return RuntimeError(
                "iPhone 开发者模式已开启，但 Instruments 服务不可用。"
                "请保持手机解锁后重连；若仍失败，请检查开发者镜像是否挂载及 iOS 版本兼容性。"
                f"（原始错误：{error}）"
            )
    return RuntimeError(
        "iPhone 的 Instruments 服务不可用，且无法读取开发者模式状态。"
        "请检查「设置 → 隐私与安全性 → 开发者模式」；若已开启，请检查开发者镜像和隧道。"
        f"（原始错误：{error}）"
    )
