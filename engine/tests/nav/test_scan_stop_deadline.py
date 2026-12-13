"""Stop deadlines retain only an atomic publication and one retryable save job."""
from __future__ import annotations

import threading
import time
from typing import Any

import numpy as np
import pytest

from gamepilot.nav import scan
from gamepilot.protocol import METHOD_NAV_SCAN_CANCEL, METHOD_NAV_SCAN_STATUS, METHOD_NAV_SCAN_STOP
from gamepilot.rpc import nav, nav_scan_save

from .test_scan import FakeDeviceSession, clean_scans, rpc, world_texture
from .test_scan_lifecycle import start_ready

__all__ = ["clean_scans", "rpc"]


@pytest.mark.parametrize("stage", ["feed", "preview"])
def test_stop_freezes_last_complete_publication(monkeypatch: pytest.MonkeyPatch, stage: str) -> None:
    source = FakeDeviceSession()
    session = scan.ScanSession(source, (0, 0, 1, 1))
    first = world_texture(100, 100)
    source.push(first)
    session._consume_once()
    published = session.snapshot()
    entered, release = threading.Event(), threading.Event()
    if stage == "feed":
        original = session._stitcher.feed

        def blocked(*args: Any, **kwargs: Any) -> Any:
            entered.set()
            assert release.wait(3)
            return original(*args, **kwargs)

        monkeypatch.setattr(session._stitcher, "feed", blocked)
    else:
        original_preview = scan.store.preview_data_url

        def blocked_preview(*args: Any, **kwargs: Any) -> Any:
            entered.set()
            assert release.wait(3)
            return original_preview(*args, **kwargs)

        monkeypatch.setattr(scan.store, "preview_data_url", blocked_preview)
    # Shifted overlapping texture guarantees a changed canvas/preview.
    world = world_texture(120, 100)
    if stage == "preview":
        # Force a fresh preview without relying on registration quality.
        session._preview_cache = None
    source.push(world[:, :100])
    worker = threading.Thread(target=session._consume_once)
    worker.start()
    try:
        assert entered.wait(2)
        began = time.monotonic()
        image = session.stop()
        assert time.monotonic() - began < 0.2
        assert np.array_equal(image, first)
        assert session.snapshot()["state"] == "stopped"
    finally:
        release.set()
        worker.join(3)
    assert not worker.is_alive()
    assert session.snapshot()["frames"] == published["frames"]
    assert np.array_equal(session.stop(), first)
    assert session.snapshot()["state"] == "stopped"


@pytest.mark.parametrize("stage", ["create_from_image", "save_patch", "preview_data_url"])
def test_slow_save_is_bounded_and_retry_uses_same_job(
    rpc: Any, monkeypatch: pytest.MonkeyPatch, stage: str,
) -> None:
    methods, manager = rpc
    scan_id = start_ready(methods, manager)
    monkeypatch.setattr(nav_scan_save, "SAVE_WAIT_SECONDS", 0.03)
    original = getattr(nav.store, stage)
    entered, release = threading.Event(), threading.Event()
    calls = []

    def blocked(*args: Any, **kwargs: Any) -> Any:
        calls.append(1)
        entered.set()
        assert release.wait(3)
        return original(*args, **kwargs)

    monkeypatch.setattr(nav.store, stage, blocked)
    params = {"scanId": scan_id, "name": "saved"}
    try:
        began = time.monotonic()
        with pytest.raises(ValueError, match="仍在保存"):
            methods[METHOD_NAV_SCAN_STOP](params)
        assert time.monotonic() - began < 0.3
        assert entered.is_set()
        assert methods[METHOD_NAV_SCAN_STATUS]({"scanId": scan_id})["state"] == "stopped"
        with pytest.raises(ValueError, match="仍在保存"):
            methods[METHOD_NAV_SCAN_STOP](params)
        with pytest.raises(ValueError, match="保存已开始"):
            methods[METHOD_NAV_SCAN_CANCEL]({"scanId": scan_id})
        assert scan_id in nav._SCANS
        future = nav._SCANS[scan_id].save_future
    finally:
        release.set()
    assert future is not None
    future.result(timeout=3)
    assert scan_id in nav._SCANS  # completion alone never drops a session
    assert methods[METHOD_NAV_SCAN_STOP](params)["map"]["name"] == "saved"
    assert len(calls) == 1
    assert len(nav.store.list_maps()) == 1
    assert scan_id not in nav._SCANS
    assert methods[METHOD_NAV_SCAN_STOP](params)["map"]["name"] == "saved"
    assert len(nav.store.list_maps()) == 1


@pytest.mark.parametrize("retry", [True, False])
def test_late_save_failure_can_retry_or_cancel(rpc: Any, monkeypatch: pytest.MonkeyPatch, retry: bool) -> None:
    methods, manager = rpc
    scan_id = start_ready(methods, manager)
    monkeypatch.setattr(nav_scan_save, "SAVE_WAIT_SECONDS", 0.02)
    entered, release = threading.Event(), threading.Event()
    original = nav.store.save_patch

    def fail(*args: Any, **kwargs: Any) -> Any:
        entered.set()
        assert release.wait(3)
        raise OSError("late disk error")

    monkeypatch.setattr(nav.store, "save_patch", fail)
    params = {"scanId": scan_id, "name": "saved"}
    try:
        with pytest.raises(ValueError, match="仍在保存"):
            methods[METHOD_NAV_SCAN_STOP](params)
        assert entered.is_set()
        future = nav._SCANS[scan_id].save_future
    finally:
        release.set()
    assert future is not None
    with pytest.raises(OSError, match="late disk error"):
        future.result(timeout=3)
    if retry:
        # First retry acknowledges/clears the failed task, next one retries I/O.
        with pytest.raises(OSError, match="late disk error"):
            methods[METHOD_NAV_SCAN_STOP](params)
        monkeypatch.setattr(nav.store, "save_patch", original)
        monkeypatch.setattr(nav_scan_save, "SAVE_WAIT_SECONDS", 2)
        assert methods[METHOD_NAV_SCAN_STOP](params)["map"]["name"] == "saved"
        assert len(nav.store.list_maps()) == 1
    else:
        assert methods[METHOD_NAV_SCAN_CANCEL]({"scanId": scan_id}) == {"ok": True}
    assert scan_id not in nav._SCANS
