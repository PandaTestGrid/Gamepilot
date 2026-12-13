import asyncio
from unittest.mock import AsyncMock, MagicMock

import pytest

from gamepilot.devices.ios_diagnostics import explain_missing_developer_service


@pytest.mark.parametrize("enabled", [False, True])
def test_reports_measured_developer_mode(monkeypatch, enabled):
    client = MagicMock()
    client.__aenter__ = AsyncMock(return_value=client)
    client.__aexit__ = AsyncMock()
    client.get_developer_mode_status = AsyncMock(return_value=enabled)
    factory = AsyncMock(return_value=client)
    monkeypatch.setattr("pymobiledevice3.lockdown.create_using_usbmux", factory)
    error = asyncio.run(explain_missing_developer_service("phone", RuntimeError("No such service")))
    factory.assert_awaited_once_with(serial="phone", autopair=False)
    assert ("开发者模式已开启" if enabled else "开发者模式未开启") in str(error)
    if not enabled:
        assert "设置 → 隐私与安全性 → 开发者模式" in str(error)


def test_unknown_status_is_not_reported_as_disabled(monkeypatch):
    monkeypatch.setattr(
        "pymobiledevice3.lockdown.create_using_usbmux", AsyncMock(side_effect=RuntimeError("offline"))
    )
    error = asyncio.run(explain_missing_developer_service("phone", RuntimeError("No such service")))
    assert "无法读取开发者模式状态" in str(error)
    assert "开发者模式未开启" not in str(error)
