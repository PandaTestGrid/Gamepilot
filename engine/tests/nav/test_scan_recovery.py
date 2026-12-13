"""Idempotent start recovers unsaved scans without changing their lifecycle."""

from __future__ import annotations

from typing import Any

import pytest

from gamepilot.nav import projects
from gamepilot.protocol import METHOD_NAV_SCAN_START, METHOD_NAV_SCAN_STATUS, METHOD_NAV_SCAN_STOP
from gamepilot.rpc import nav

from .test_scan import FakeDeviceSession, clean_scans, rpc, wait_until, world_texture

__all__ = ["clean_scans", "rpc"]


@pytest.mark.parametrize("state", ["waiting", "paused", "stopped", "error", "limit", "disconnected"])
@pytest.mark.parametrize("selection", [
    {"roi": [0, 0, 0.5, 0.5]},
    {"roi": [0.2, 0.2, 0.6, 0.6]},
    {"roi": "invalid", "profile": "invalid"},
    {},
])
def test_start_recovers_original_session_and_roi(
    rpc: Any, monkeypatch: pytest.MonkeyPatch, state: str, selection: dict[str, Any]
) -> None:
    methods, manager = rpc
    manager.sessions["dev"] = FakeDeviceSession()
    request = {"deviceId": "dev", "roi": [0, 0, 0.5, 0.5]}
    scan_id = methods[METHOD_NAV_SCAN_START](request)["scanId"]
    session = nav._SCANS[scan_id]
    if state == "paused":
        session.set_paused(True)
    elif state not in ("waiting", "paused"):
        session.stop()
        session._state = state
    before = session.snapshot()
    worker = session._thread

    def forbidden(*args: Any, **kwargs: Any) -> Any:
        pytest.fail("recovery must not touch device, construct, start, stop, or cancel a scan")

    monkeypatch.setattr(manager, "get", forbidden)
    monkeypatch.setattr(nav.scan, "ScanSession", forbidden)
    monkeypatch.setattr(session, "start", forbidden)
    monkeypatch.setattr(session, "stop", forbidden)
    # Restore cancel for the shared teardown fixture.
    with monkeypatch.context() as patch:
        patch.setattr(session, "cancel", forbidden)
        for _ in range(2):
            recovered = methods[METHOD_NAV_SCAN_START]({"deviceId": "dev", **selection})
            assert recovered == {
                "scanId": scan_id,
                "resumed": True,
                "roi": [0, 0, 0.5, 0.5],
                "deviceId": "dev",
                "projectId": projects.DEFAULT_PROJECT,
            }
    assert list(nav._SCANS) == [scan_id]
    assert nav._SCANS[scan_id] is session
    assert session._thread is worker
    after = methods[METHOD_NAV_SCAN_STATUS]({"scanId": scan_id})
    for key in ("state", "active", "paused", "frames", "placed", "preview", "error"):
        assert after[key] == before[key]


@pytest.mark.parametrize("terminal", [False, True])
def test_start_rejects_other_project_without_adopting_session(
    rpc: Any, monkeypatch: pytest.MonkeyPatch, terminal: bool
) -> None:
    methods, manager = rpc
    original_project = projects.create("Original")
    other_project = projects.create("Other")
    manager.sessions["dev"] = FakeDeviceSession()
    request = {"deviceId": "dev", "roi": [0, 0, 1, 1], "projectId": original_project["id"]}
    scan_id = methods[METHOD_NAV_SCAN_START](request)["scanId"]
    session = nav._SCANS[scan_id]
    if terminal:
        session.stop()
    before = session.snapshot()

    def forbidden(*args: Any, **kwargs: Any) -> Any:
        pytest.fail("cross-project rejection must not require the disconnected device")

    monkeypatch.setattr(manager, "get", forbidden)
    with pytest.raises(ValueError, match=r"其他项目.*切回原项目保存或取消"):
        methods[METHOD_NAV_SCAN_START]({**request, "projectId": other_project["id"], "roi": "invalid"})
    assert list(nav._SCANS) == [scan_id]
    assert nav._SCANS[scan_id] is session
    assert session.project_id == original_project["id"]
    assert session.snapshot()["state"] == before["state"]
    assert methods[METHOD_NAV_SCAN_START](request)["scanId"] == scan_id


def test_recovered_disconnected_scan_can_still_be_saved(rpc: Any) -> None:
    methods, manager = rpc
    source = FakeDeviceSession()
    source.push(world_texture(100, 100))
    manager.sessions["dev"] = source
    scan_id = methods[METHOD_NAV_SCAN_START]({"deviceId": "dev", "roi": [0, 0, 1, 1]})["scanId"]
    assert wait_until(lambda: nav._SCANS[scan_id].snapshot()["placed"] == 1)
    session = nav._SCANS[scan_id]
    session.stop()
    session._state = "disconnected"
    del manager.sessions["dev"]
    recovered = methods[METHOD_NAV_SCAN_START]({"deviceId": "dev"})
    assert recovered["scanId"] == scan_id
    saved = methods[METHOD_NAV_SCAN_STOP]({"scanId": recovered["scanId"], "name": "Recovered"})
    assert saved["map"]["name"] == "Recovered"
    assert scan_id not in nav._SCANS
