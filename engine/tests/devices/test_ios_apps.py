"""Mock-only iOS enumeration: no discovery, pairing, tunnel, or real USB calls."""

import asyncio
import sys
import threading
from types import ModuleType, SimpleNamespace
from unittest.mock import AsyncMock, Mock

import pytest

from gamepilot.devices import ios_apps


@pytest.fixture
def backend(monkeypatch):
    lockdown = SimpleNamespace(close=AsyncMock())
    service = SimpleNamespace(get_apps=AsyncMock(return_value={}), close=AsyncMock())
    create = AsyncMock(return_value=lockdown)
    factory = Mock(return_value=service)
    lockdown_module = ModuleType("pymobiledevice3.lockdown")
    lockdown_module.create_using_usbmux = create
    service_module = ModuleType("pymobiledevice3.services.installation_proxy")
    service_module.InstallationProxyService = factory
    monkeypatch.setitem(sys.modules, lockdown_module.__name__, lockdown_module)
    monkeypatch.setitem(sys.modules, service_module.__name__, service_module)
    return SimpleNamespace(lockdown=lockdown, service=service, create=create, factory=factory)


def test_names_ids_fallback_and_deterministic_order():
    assert ios_apps.normalize_apps({
        "com.game": {"CFBundleDisplayName": " 游戏 ", "CFBundleName": "internal"},
        "com.name": {"CFBundleDisplayName": " ", "CFBundleName": "Name"},
        "com.id": {"CFBundleDisplayName": None, "CFBundleName": 42},
    }) == [
        {"packageName": "com.id", "name": "com.id"},
        {"packageName": "com.name", "name": "Name"},
        {"packageName": "com.game", "name": "游戏"},
    ]
    assert ios_apps.normalize_apps({}) == []


@pytest.mark.parametrize("records", [None, [], {"": {}}, {"com.app": None}, {3: {}}])
def test_invalid_response_is_error_not_empty_success(records):
    with pytest.raises(RuntimeError, match=r"有效|无效"):
        ios_apps.normalize_apps(records)


def test_independent_connection_and_cleanup(backend):
    backend.service.get_apps.return_value = {"com.apple.Settings": {"CFBundleDisplayName": "设置"}}
    controller = SimpleNamespace(udid="selected-udid", _session=Mock(), _hid=Mock())
    assert ios_apps.list_apps(controller) == [{"packageName": "com.apple.Settings", "name": "设置"}]
    backend.create.assert_awaited_once_with(serial="selected-udid", autopair=False)
    backend.factory.assert_called_once_with(backend.lockdown)
    backend.service.get_apps.assert_awaited_once_with(application_type="Any")
    backend.service.close.assert_awaited_once()
    backend.lockdown.close.assert_awaited_once()
    assert controller._session.mock_calls == []
    assert controller._hid.mock_calls == []


def test_sync_bridge_from_running_event_loop(backend):
    caller_thread = threading.get_ident()
    threads = []

    async def query(**kwargs):
        threads.append(threading.get_ident())
        return {}

    backend.service.get_apps.side_effect = query

    async def caller():
        loop = asyncio.get_running_loop()
        assert ios_apps.list_apps(SimpleNamespace(udid="selected")) == []
        assert asyncio.get_running_loop() is loop

    asyncio.run(caller())
    assert threads and threads[0] != caller_thread


@pytest.mark.parametrize("stage", ["create", "construct", "query", "normalize"])
def test_errors_propagate_and_owned_resources_close(backend, stage):
    if stage == "create":
        backend.create.side_effect = RuntimeError("failure")
    elif stage == "construct":
        backend.factory.side_effect = RuntimeError("failure")
    elif stage == "query":
        backend.service.get_apps.side_effect = RuntimeError("failure")
    else:
        backend.service.get_apps.return_value = None
    with pytest.raises(RuntimeError):
        ios_apps.list_apps(SimpleNamespace(udid="selected"))
    assert backend.service.close.await_count == (0 if stage in ("create", "construct") else 1)
    assert backend.lockdown.close.await_count == (0 if stage == "create" else 1)


def test_query_timeout_cancels_then_closes_both(backend, monkeypatch):
    cancelled = []

    async def hang(**kwargs):
        try:
            await asyncio.Event().wait()
        finally:
            cancelled.append(True)

    backend.service.get_apps.side_effect = hang
    monkeypatch.setattr(ios_apps, "APPS_TIMEOUT", 0.01)
    with pytest.raises(RuntimeError, match="超时"):
        ios_apps.list_apps(SimpleNamespace(udid="selected"))
    assert cancelled == [True]
    backend.service.close.assert_awaited_once()
    backend.lockdown.close.assert_awaited_once()


def test_external_cancellation_still_closes(backend):
    async def caller():
        ready = asyncio.Event()

        async def hang(**kwargs):
            ready.set()
            await asyncio.Event().wait()

        backend.service.get_apps.side_effect = hang
        task = asyncio.create_task(ios_apps._read_apps("selected"))
        await ready.wait()
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task

    asyncio.run(caller())
    backend.service.close.assert_awaited_once()
    backend.lockdown.close.assert_awaited_once()


@pytest.mark.parametrize("failure", ["raise", "hang"])
def test_service_cleanup_failure_does_not_skip_lockdown(backend, monkeypatch, failure):
    async def close():
        if failure == "raise":
            raise OSError("close failure")
        await asyncio.Event().wait()

    backend.service.close.side_effect = close
    monkeypatch.setattr(ios_apps, "CLOSE_TIMEOUT", 0.01)
    assert ios_apps.list_apps(SimpleNamespace(udid="selected")) == []
    backend.lockdown.close.assert_awaited_once()


@pytest.mark.parametrize("udid", ["", " ", None])
def test_missing_udid_never_opens_connection(backend, udid):
    with pytest.raises(ValueError, match="udid"):
        ios_apps.list_apps(SimpleNamespace(udid=udid))
    backend.create.assert_not_called()
