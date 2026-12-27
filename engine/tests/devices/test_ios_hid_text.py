"""iOS 虚拟键盘文本输入：新版键码用法与粘贴板中文回退。"""

from __future__ import annotations

import asyncio
from types import SimpleNamespace
from typing import Any, ClassVar

import pytest

from gamepilot.devices import ios_hid
from gamepilot.devices.ios_hid import HidBridge


class FakeUHS:
    def __init__(self) -> None:
        self.reports: list[tuple[int, tuple[int, ...]]] = []

    async def create_keyboard_service(self) -> int:
        return 7

    async def send_keyboard(self, service_id: int, usage_codes: Any = (), timestamp: Any = None) -> None:
        self.reports.append((service_id, tuple(usage_codes)))


class FakePasteboardService:
    texts: ClassVar[list[str]] = []

    def __init__(self, rsd: Any) -> None:
        self.rsd = rsd

    async def __aenter__(self) -> FakePasteboardService:
        return self

    async def __aexit__(self, *_args: Any) -> None:
        return None

    async def set_text(self, text: str) -> None:
        self.texts.append(text)


def make_bridge() -> tuple[HidBridge, FakeUHS]:
    bridge = HidBridge("UDID")
    uhs = FakeUHS()
    bridge._uhs = uhs
    bridge._session = SimpleNamespace(rsd=lambda: SimpleNamespace(ok=True))  # type: ignore[assignment]
    return bridge, uhs


@pytest.fixture(autouse=True)
def no_sleep(monkeypatch: pytest.MonkeyPatch) -> None:
    async def sleep(_seconds: float) -> None:
        return None

    monkeypatch.setattr(ios_hid, "asyncio_sleep", sleep)


def test_ascii_uses_new_send_keyboard_with_shift_and_release() -> None:
    from pymobiledevice3.remote.core_device.hid_service import KEY_A, KEY_LEFT_SHIFT

    bridge, uhs = make_bridge()
    asyncio.run(bridge._atext("aA"))
    assert uhs.reports == [
        (7, (KEY_A,)),
        (7, ()),
        (7, (KEY_LEFT_SHIFT,)),
        (7, (KEY_LEFT_SHIFT, KEY_A)),
        (7, ()),
        (7, ()),
    ]


def test_non_ascii_uses_pasteboard_and_command_v(monkeypatch: pytest.MonkeyPatch) -> None:
    import pymobiledevice3.remote.core_device.pasteboard_service as pasteboard_service
    from pymobiledevice3.remote.core_device.hid_service import KEY_LEFT_GUI, KEY_V

    FakePasteboardService.texts = []
    monkeypatch.setattr(pasteboard_service, "PasteboardService", FakePasteboardService)
    bridge, uhs = make_bridge()
    asyncio.run(bridge._atext("你好"))
    assert FakePasteboardService.texts == ["你好"]
    assert uhs.reports == [
        (7, (KEY_LEFT_GUI,)),
        (7, (KEY_LEFT_GUI, KEY_V)),
        (7, ()),
    ]
