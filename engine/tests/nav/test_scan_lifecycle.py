"""暂停、异常停止与保存重试的回归。"""

from __future__ import annotations

import threading
from concurrent.futures import ThreadPoolExecutor
from typing import Any

import numpy as np
import pytest

from gamepilot.nav import scan, stitcher
from gamepilot.nav.canvas import CanvasLimitError
from gamepilot.protocol import (
    METHOD_NAV_SCAN_CANCEL,
    METHOD_NAV_SCAN_PAUSE,
    METHOD_NAV_SCAN_START,
    METHOD_NAV_SCAN_STATUS,
    METHOD_NAV_SCAN_STOP,
)
from gamepilot.rpc import nav

from .test_scan import FakeDeviceSession, FakeManager, clean_scans, rpc, wait_until, world_texture

# Pytest fixtures imported for the same isolated RPC harness.
__all__ = ["clean_scans", "rpc"]


def test_pause_does_not_consume_and_resume_resets_prediction() -> None:
    source = FakeDeviceSession()
    session = scan.ScanSession(source, (0, 0, 1, 1))
    assert session.snapshot()["state"] == "waiting"
    source.push(world_texture(100, 100))
    assert session._consume_once()
    session._stitcher._velocity = (12, 34)
    snapshot = session.set_paused(True)
    assert snapshot["paused"] and snapshot["active"] and snapshot["state"] == "paused"
    old_index = session._last_index
    source.push(world_texture(100, 100))
    assert not session._consume_once()
    assert session._last_index == old_index
    assert session.snapshot()["frames"] == 1
    assert session.set_paused(False)["state"] == "capturing"
    assert session._reset_prediction_pending  # Reset is deferred to the single consumer.
    assert session._consume_once()
    assert session._stitcher._velocity == (0, 0)
    assert session.snapshot()["unchanged"] == 1
    session.cancel()
    with pytest.raises(ValueError, match="采集已停止"):
        session.set_paused(False)


def test_snapshot_counts_unaligned_and_skipped(monkeypatch: pytest.MonkeyPatch) -> None:
    source = FakeDeviceSession()
    session = scan.ScanSession(source, (0, 0, 1, 1))
    source.push(world_texture(100, 100))
    session._consume_once()
    monkeypatch.setattr(stitcher, "register", lambda *args, **kwargs: None)
    source.push(world_texture(100, 100, seed=10))
    session._consume_once()
    assert session.snapshot()["unaligned"] == 1
    tiny_source = FakeDeviceSession()
    tiny = scan.ScanSession(tiny_source, (0, 0, 1, 1))
    tiny_source.push(world_texture(10, 10))
    tiny._consume_once()
    assert tiny.snapshot()["skipped"] == 1


def test_snapshot_avoids_full_image_conversion_when_unchanged(monkeypatch: pytest.MonkeyPatch) -> None:
    source = FakeDeviceSession()
    session = scan.ScanSession(source, (0, 0, 1, 1))
    source.push(world_texture(100, 100))
    session._consume_once()
    first = session.snapshot()

    def forbidden() -> None:
        pytest.fail("unchanged snapshot converted full canvas")

    monkeypatch.setattr(session._stitcher, "image", forbidden)
    assert session.snapshot()["preview"] == first["preview"]
    source.push(world_texture(100, 100))
    session._consume_once()
    assert session.snapshot()["unchanged"] == 1


def test_resolution_change_stops_even_when_crop_size_unchanged() -> None:
    source = FakeDeviceSession()
    session = scan.ScanSession(source, (0, 0, 0.5, 0.5), poll_interval=0.001)
    source.push(world_texture(200, 200))
    session.start()
    try:
        assert wait_until(lambda: session.snapshot()["placed"] == 1)
        source.push(world_texture(201, 201))  # rounded ROI still 100x100
        assert wait_until(lambda: not session.is_active)
        session._thread.join(timeout=1)
        assert not session._thread.is_alive()
        snapshot = session.snapshot()
        assert snapshot["state"] == "error"
        assert "分辨率变化" in snapshot["error"]
        assert snapshot["placed"] == 1
        assert session.stop() is not None
    finally:
        session.cancel()


def test_canvas_limit_stops_worker_preserving_image(monkeypatch: pytest.MonkeyPatch) -> None:
    source = FakeDeviceSession()
    session = scan.ScanSession(source, (0, 0, 1, 1), poll_interval=0.001)
    source.push(world_texture(100, 100))
    session.start()
    try:
        assert wait_until(lambda: session.snapshot()["placed"] == 1)

        def full(*args: Any) -> None:
            raise CanvasLimitError

        monkeypatch.setattr(session._stitcher._canvas, "place", full)
        # Exercise the injected registration/placement failure, not the
        # independent exact-native unchanged shortcut for this identical frame.
        monkeypatch.setattr(stitcher, "exact_native_position", lambda *args: None)
        monkeypatch.setattr(stitcher, "static_alignment", lambda *args, **kwargs: False)
        monkeypatch.setattr(stitcher, "verify_overlap", lambda *args, **kwargs: (1.0, 0.0))
        monkeypatch.setattr(stitcher, "register", lambda *args, **kwargs: type("Alignment", (), {"x": 20, "y": 0})())
        source.push(world_texture(100, 100))
        assert wait_until(lambda: not session.is_active)
        session._thread.join(timeout=1)
        assert not session._thread.is_alive()
        snapshot = session.snapshot()
        assert snapshot["state"] == "limit"
        assert snapshot["skipped"] == 1
        assert snapshot["placed"] == 1
        assert np.array_equal(session.stop(), source.last_frame)
    finally:
        session.cancel()


def start_ready(methods: dict[str, Any], manager: FakeManager, device_id: str = "dev") -> str:
    source = FakeDeviceSession()
    source.push(world_texture(100, 100))
    manager.sessions[device_id] = source
    scan_id = methods[METHOD_NAV_SCAN_START]({"deviceId": device_id, "roi": [0, 0, 1, 1]})["scanId"]
    assert wait_until(lambda: methods[METHOD_NAV_SCAN_STATUS]({"scanId": scan_id})["placed"] == 1)
    return scan_id


def test_pause_rpc_validates_boolean(rpc: Any) -> None:
    methods, manager = rpc
    scan_id = start_ready(methods, manager)
    for raw in (None, 0, 1, "true"):
        with pytest.raises(ValueError, match="布尔值"):
            methods[METHOD_NAV_SCAN_PAUSE]({"scanId": scan_id, "paused": raw})
    assert methods[METHOD_NAV_SCAN_PAUSE]({"scanId": scan_id, "paused": True})["state"] == "paused"
    assert methods[METHOD_NAV_SCAN_PAUSE]({"scanId": scan_id, "paused": False})["paused"] is False


@pytest.mark.parametrize("failure_stage", ["create_from_image", "save_patch", "preview_data_url"])
def test_stop_failure_is_retryable_and_recovers_same_device(
    rpc: Any, monkeypatch: pytest.MonkeyPatch, failure_stage: str
) -> None:
    methods, manager = rpc
    scan_id = start_ready(methods, manager)
    original = getattr(nav.store, failure_stage)

    def fail(*args: Any, **kwargs: Any) -> Any:
        raise OSError("disk unavailable")

    monkeypatch.setattr(nav.store, failure_stage, fail)
    with pytest.raises(OSError, match="disk unavailable"):
        methods[METHOD_NAV_SCAN_STOP]({"scanId": scan_id, "name": "map"})
    assert methods[METHOD_NAV_SCAN_STATUS]({"scanId": scan_id})["state"] == "stopped"
    recovered = methods[METHOD_NAV_SCAN_START]({"deviceId": "dev", "roi": [0, 0, 1, 1]})
    assert recovered["scanId"] == scan_id
    assert recovered["resumed"] is True
    monkeypatch.setattr(nav.store, failure_stage, original)
    other_id = start_ready(methods, manager, "other")
    assert scan_id in nav._SCANS and other_id in nav._SCANS
    result = methods[METHOD_NAV_SCAN_STOP]({"scanId": scan_id, "name": "renamed on retry"})
    assert result["map"]["name"] == "renamed on retry"
    assert scan_id not in nav._SCANS
    assert len(nav.store.list_maps()) == 1


def test_empty_stop_preserved_until_cancel(rpc: Any) -> None:
    methods, manager = rpc
    manager.sessions["dev"] = FakeDeviceSession()
    scan_id = methods[METHOD_NAV_SCAN_START]({"deviceId": "dev", "roi": [0, 0, 1, 1]})["scanId"]
    with pytest.raises(ValueError, match="取消后重新采集"):
        methods[METHOD_NAV_SCAN_STOP]({"scanId": scan_id, "name": "empty"})
    assert methods[METHOD_NAV_SCAN_STATUS]({"scanId": scan_id})["state"] == "stopped"
    assert methods[METHOD_NAV_SCAN_CANCEL]({"scanId": scan_id}) == {"ok": True}


@pytest.mark.parametrize("competing_method", [METHOD_NAV_SCAN_STOP, METHOD_NAV_SCAN_PAUSE])
def test_concurrent_stop_serializes_operations(
    rpc: Any, monkeypatch: pytest.MonkeyPatch, competing_method: str
) -> None:
    methods, manager = rpc
    scan_id = start_ready(methods, manager)
    entered, release = threading.Event(), threading.Event()
    original = nav.store.create_from_image
    calls = []

    def blocked_create(*args: Any, **kwargs: Any) -> Any:
        calls.append(1)
        entered.set()
        assert release.wait(3)
        return original(*args, **kwargs)

    monkeypatch.setattr(nav.store, "create_from_image", blocked_create)
    params = {"scanId": scan_id, "name": "map"}
    with ThreadPoolExecutor(max_workers=2) as pool:
        first = pool.submit(methods[METHOD_NAV_SCAN_STOP], params)
        assert entered.wait(3)
        second = pool.submit(methods[competing_method], {**params, "paused": True})
        release.set()
        assert first.result()["map"]
        if competing_method == METHOD_NAV_SCAN_STOP:
            assert second.result() == first.result()
        else:
            with pytest.raises(ValueError, match="扫描不存在"):
                second.result()
    assert len(calls) == 1
    assert len(nav.store.list_maps()) == 1
