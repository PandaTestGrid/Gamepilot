"""Source transport diagnostics stay distinct from conservative registration errors."""
import threading
from types import SimpleNamespace

import numpy as np
import pytest

from gamepilot.nav import scan
from gamepilot.nav.stitcher import Outcome
from gamepilot.protocol import METHOD_NAV_SCAN_START, METHOD_NAV_SCAN_STATUS, METHOD_NAV_SCAN_STOP

from .test_scan import FakeDeviceSession, clean_scans, rpc, wait_until, world_texture

__all__ = ["clean_scans", "rpc"]


def test_disconnected_preserves_preview_and_can_save(rpc):
    methods, manager = rpc
    source = FakeDeviceSession()
    source._stop = threading.Event()
    source.push(world_texture(100, 100))
    manager.sessions["dev"] = source
    scan_id = methods[METHOD_NAV_SCAN_START]({"deviceId": "dev", "roi": [0, 0, 1, 1]})["scanId"]
    assert wait_until(lambda: methods[METHOD_NAV_SCAN_STATUS]({"scanId": scan_id})["placed"] == 1)
    source._latest_frame = None
    source._stop.set()
    assert wait_until(lambda: not methods[METHOD_NAV_SCAN_STATUS]({"scanId": scan_id})["active"])
    status = methods[METHOD_NAV_SCAN_STATUS]({"scanId": scan_id})
    assert status["state"] == status["sourceState"] == "disconnected"
    assert status["error"] is None and status["sourceError"]
    assert status["preview"]
    saved = methods[METHOD_NAV_SCAN_STOP]({"scanId": scan_id, "name": "断连保留"})
    assert saved["map"]["width"] == 100


def test_no_new_frame_stale_then_recovers_without_old_fallback(monkeypatch):
    now = [10.0]
    monkeypatch.setattr(scan.time, "monotonic", lambda: now[0])
    source = FakeDeviceSession()
    source.push(world_texture(100, 100))
    session = scan.ScanSession(source, (0, 0, 1, 1))
    assert session._consume_once()
    assert session.snapshot()["lastOutcome"] == "placed"
    assert not session._consume_once()
    assert session.snapshot()["lastOutcome"] == "placed"
    source._latest_frame = None  # last_frame still exists but must not be consumed
    now[0] += 3.1
    assert not session._consume_once()
    stale = session.snapshot()
    assert stale["active"] and stale["sourceState"] == "stale"
    assert stale["lastOutcome"] == "placed"
    assert stale["frameAgeMs"] >= 3000 and stale["frames"] == 1
    source.push(world_texture(100, 100))
    assert session._consume_once()
    recovered = session.snapshot()
    assert recovered["sourceState"] == "connected" and recovered["sourceError"] is None
    assert recovered["lastOutcome"] == "unchanged"
    assert recovered["frameAgeMs"] == 0 and recovered["processingMs"] >= 0
    session.cancel()


def test_capture_error_separate_from_registration_error(monkeypatch):
    source = FakeDeviceSession()
    source.push(world_texture(100, 100))
    session = scan.ScanSession(source, (0, 0, 1, 1))
    session._consume_once()
    with session._work_lock:
        session._stitcher.error = "画面未能拼接"
        session._publish()
    source.capture_error = "截图通道失败"
    source.push(world_texture(100, 100))
    assert not session._consume_once()
    status = session.snapshot()
    assert status["sourceState"] == "error" and status["sourceError"] == "截图通道失败"
    assert status["error"] == "画面未能拼接"
    source.capture_error = None
    assert session._consume_once()
    assert session.snapshot()["sourceState"] == "connected"
    session.cancel()


def test_pause_freezes_frame_age_and_does_not_report_stale(monkeypatch):
    now = [10.0]
    monkeypatch.setattr(scan.time, "monotonic", lambda: now[0])
    source = FakeDeviceSession()
    source.push(world_texture(100, 100))
    session = scan.ScanSession(source, (0, 0, 1, 1))
    session._consume_once()
    now[0] += .1
    session.set_paused(True)
    age = session.snapshot()["frameAgeMs"]
    now[0] += 100
    assert not session._consume_once()
    assert session.snapshot()["frameAgeMs"] == age
    assert session.snapshot()["sourceState"] != "stale"
    session.set_paused(False)
    assert not session._consume_once()
    assert session.snapshot()["sourceState"] == "waiting"
    assert session.snapshot()["frameAgeMs"] == pytest.approx(age, abs=1)
    session.cancel()


def test_no_index_legacy_compatibility_deduplicates_image_identity():
    source = SimpleNamespace(last_frame=world_texture(100, 100))
    session = scan.ScanSession(source, (0, 0, 1, 1))
    assert session._consume_once()
    assert not session._consume_once()
    assert session.snapshot()["sourceFrameIndex"] is None
    source.last_frame = source.last_frame.copy()
    assert session._consume_once()
    assert session.snapshot()["lastOutcome"] == "unchanged"
    session.cancel()


def test_disconnected_even_while_paused():
    source = FakeDeviceSession()
    source._stop = threading.Event()
    session = scan.ScanSession(source, (0, 0, 1, 1))
    session.set_paused(True)
    source._stop.set()
    assert not session._consume_once()
    assert not session.is_active
    assert session.snapshot()["sourceState"] == "disconnected"
    session.cancel()


def test_unaligned_outcome_does_not_claim_disconnected(monkeypatch):
    source = FakeDeviceSession()
    source.push(world_texture(100, 100))
    session = scan.ScanSession(source, (0, 0, 1, 1))
    session._consume_once()
    monkeypatch.setattr(session._stitcher, "feed", lambda image, **kwargs: Outcome.UNALIGNED)
    source.push(np.zeros((100, 100, 3), np.uint8))
    assert session._consume_once()
    status = session.snapshot()
    assert status["sourceState"] == "connected" and status["lastOutcome"] == "unaligned"
    assert status["sourceError"] is None
    session.cancel()
