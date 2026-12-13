"""DDI 挂载后刷新 RSD 服务快照，且不打断采集隧道。"""

from __future__ import annotations

import asyncio
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock

import pytest

from gamepilot.devices.ios_hid import HidBridge

SERVICE = "com.apple.coredevice.hid.universalhidservice"
MISSING = f"No such service: {SERVICE}"


class FakeSession:
    def __init__(self) -> None:
        self._rsd = SimpleNamespace(
            product_version="26.0",
            peer_info={"Services": {}},
            service=SimpleNamespace(address=("::1", 58783)),
            name="iPhone",
            open_connection=object(),
            auxiliary_metadata={"device": "metadata"},
            handshake_uuid=object(),
        )

    def rsd(self) -> Any:
        return self._rsd

    def run(self, coro: Any, timeout: float = 20.0) -> Any:
        return asyncio.run(coro)


class FakeUHS:
    def __init__(self, rsd: Any) -> None:
        self.rsd = rsd

    async def connect(self) -> None:
        if SERVICE not in self.rsd.peer_info["Services"]:
            raise RuntimeError(MISSING)


class FakeIndigo:
    def __init__(self, _rsd: Any) -> None:
        pass

    async def connect(self) -> None:
        pass


@pytest.fixture
def services(monkeypatch: pytest.MonkeyPatch) -> SimpleNamespace:
    import pymobiledevice3.remote.core_device.hid_service as hid_service
    import pymobiledevice3.remote.remote_service_discovery as discovery
    import pymobiledevice3.services.mobile_image_mounter as mounter

    state = SimpleNamespace(mounted=False, snapshots=[], opened=[], closed=[], ready_after=1)

    async def auto_mount(rsd: Any) -> None:
        state.mounted = True
        # Mounting doesn't change the existing RSD handshake snapshot.
        assert SERVICE not in rsd.peer_info["Services"]

    class FreshRSD:
        def __init__(self, address: Any, **kwargs: Any) -> None:
            state.opened.append((address, kwargs))
            ready = state.mounted and len(state.opened) >= state.ready_after
            self.peer_info = {"Services": {SERVICE: {"Port": 1234}} if ready else {}}
            state.snapshots.append(self.peer_info)

        async def __aenter__(self) -> FreshRSD:
            return self

        async def __aexit__(self, *_args: Any) -> None:
            state.closed.append(self)

    monkeypatch.setattr(hid_service, "UniversalHIDServiceService", FakeUHS)
    monkeypatch.setattr(hid_service, "IndigoHIDService", FakeIndigo)
    monkeypatch.setattr(discovery, "RemoteServiceDiscoveryService", FreshRSD)
    monkeypatch.setattr(mounter, "auto_mount", auto_mount)
    monkeypatch.setattr("gamepilot.devices.ios_hid.asyncio_sleep", AsyncMock())
    return state


def _bridge() -> HidBridge:
    bridge = HidBridge("00008120-000648403C78C01E")
    bridge.attach(FakeSession())  # type: ignore[arg-type]
    return bridge


def test_auto_mount_refreshes_cached_services_without_replacing_capture_rsd(services: SimpleNamespace) -> None:
    bridge = _bridge()
    original = bridge._session.rsd()
    bridge.connect()

    assert services.mounted
    assert bridge._session.rsd() is original
    assert original.peer_info is services.snapshots[-1]
    assert bridge._uhs.rsd is original
    assert services.opened == [
        (
            original.service.address,
            {
                "name": original.name,
                "open_connection": original.open_connection,
                "auxiliary_metadata": original.auxiliary_metadata,
                "handshake_uuid": original.handshake_uuid,
            },
        )
    ]
    assert len(services.closed) == 1
    assert bridge.connected


def test_auto_mount_failure_raises_actionable_message(
    services: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    import pymobiledevice3.services.mobile_image_mounter as mounter

    async def failing_auto_mount(_rsd: Any) -> None:
        raise RuntimeError("no developer disk image for iOS 26")

    monkeypatch.setattr(mounter, "auto_mount", failing_auto_mount)
    bridge = _bridge()
    with pytest.raises(RuntimeError, match=r"HID 服务未就绪.*开发者模式"):
        bridge.connect()
    assert not bridge.connected
    assert not services.opened


def test_waits_for_delayed_service_registration(services: SimpleNamespace) -> None:
    services.ready_after = 3
    bridge = _bridge()
    bridge.connect()
    assert bridge.connected
    assert len(services.opened) == len(services.closed) == 3


def test_persistent_missing_service_reports_recovery_instead_of_raw_error(services: SimpleNamespace) -> None:
    services.ready_after = 100
    bridge = _bridge()
    with pytest.raises(RuntimeError, match=r"开发者镜像已挂载.*重新插拔"):
        bridge.connect()
    assert not bridge.connected
    assert len(services.opened) == len(services.closed) == 5


def test_healthy_connection_does_not_mount_or_refresh_and_clears_error(services: SimpleNamespace) -> None:
    bridge = _bridge()
    bridge._session.rsd().peer_info["Services"][SERVICE] = {"Port": 1234}
    bridge.error = "previous failure"
    bridge.connect()
    assert bridge.connected
    assert bridge.error is None
    assert not services.mounted
    assert not services.opened


def test_other_connection_errors_do_not_mount(services: SimpleNamespace, monkeypatch: pytest.MonkeyPatch) -> None:
    import pymobiledevice3.remote.core_device.hid_service as hid_service

    class BrokenUHS(FakeUHS):
        async def connect(self) -> None:
            raise ConnectionError("connection refused")

    monkeypatch.setattr(hid_service, "UniversalHIDServiceService", BrokenUHS)
    with pytest.raises(ConnectionError, match="connection refused"):
        _bridge().connect()
    assert not services.mounted
    assert not services.opened


def test_already_mounted_image_still_refreshes_services(
    services: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    import pymobiledevice3.services.mobile_image_mounter as mounter
    from pymobiledevice3.exceptions import AlreadyMountedError

    async def already_mounted(_rsd: Any) -> None:
        services.mounted = True
        raise AlreadyMountedError()

    monkeypatch.setattr(mounter, "auto_mount", already_mounted)
    bridge = _bridge()
    bridge.connect()
    assert bridge.connected
    assert len(services.opened) == 1


def test_constructor_service_lookup_is_also_recovered(
    services: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    import pymobiledevice3.remote.core_device.hid_service as hid_service

    class EagerUHS(FakeUHS):
        def __init__(self, rsd: Any) -> None:
            super().__init__(rsd)
            if SERVICE not in rsd.peer_info["Services"]:
                raise RuntimeError(MISSING)

    monkeypatch.setattr(hid_service, "UniversalHIDServiceService", EagerUHS)
    bridge = _bridge()
    bridge.connect()
    assert bridge.connected
    assert services.mounted
