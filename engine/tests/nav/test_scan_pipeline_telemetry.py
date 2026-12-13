"""Loaded pipeline identity and stage timing separate matching from publication."""
from __future__ import annotations

import logging
import time
from types import ModuleType

import pytest

from gamepilot.nav import scan_diagnostics
from gamepilot.nav.scan import ScanSession

from .test_scan import FakeDeviceSession, world_texture


def test_fingerprint_hashes_loaded_class_properties_not_disk() -> None:
    module = ModuleType("synthetic_pipeline")
    module.__file__ = __file__
    exec("class Pipeline:\n @property\n def version(self): return 1", module.__dict__)
    first = scan_diagnostics._loaded_fingerprint((module,))
    exec("class Pipeline:\n @property\n def version(self): return 2", module.__dict__)
    second = scan_diagnostics._loaded_fingerprint((module,))
    assert first["sha256"] != second["sha256"]
    assert first["modules"]["synthetic_pipeline"] == second["modules"]["synthetic_pipeline"]


def test_pipeline_identity_contains_all_loaded_matching_stages() -> None:
    session = ScanSession(FakeDeviceSession(), (0, 0, 1, 1))
    modules = session._diagnostics.fingerprint["modules"]
    assert {
        "gamepilot.nav.scan", "gamepilot.nav.scan_frame_buffer", "gamepilot.nav.scan_keyframes",
        "gamepilot.nav.registration_proposals", "gamepilot.nav.source_pose", "gamepilot.nav.canvas_sources",
        "gamepilot.nav.observable_content", "gamepilot.nav.exact_native", "gamepilot.nav.speculative_window",
        "gamepilot.nav.native_phase", "gamepilot.nav.phase_measurement", "gamepilot.nav.static_alignment",
        "gamepilot.nav.prepared_verify", "gamepilot.nav.static_verification_pool",
    } <= modules.keys()


def test_timings_and_rate_limited_pipeline_log(monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture) -> None:
    source = FakeDeviceSession()
    session = ScanSession(source, (0, 0, 1, 1))
    original_feed = session._stitcher.feed
    original_preview = scan_diagnostics.store.preview_data_url

    def feed(*args, **kwargs):
        time.sleep(.025)
        return original_feed(*args, **kwargs)

    def preview(*args, **kwargs):
        time.sleep(.04)
        return original_preview(*args, **kwargs)

    monkeypatch.setattr(session._stitcher, "feed", feed)
    monkeypatch.setattr(scan_diagnostics.store, "preview_data_url", preview)
    source.push(world_texture(100, 100))
    with caplog.at_level(logging.INFO, logger="gamepilot.nav.scan"):
        assert session._consume_once()
        snapshot = session.snapshot()
        assert snapshot["registrationMs"] >= 20
        assert snapshot["publicationMs"] >= 35
        assert snapshot["processingMs"] >= snapshot["registrationMs"] - 1
        session._log_pipeline()
    records = [record.message for record in caplog.records if "nav scan pipeline" in record.message]
    assert len(records) == 1
    assert "registrationMs=" in records[0] and "publicationMs=" in records[0]
    assert "coalesced=" in records[0] and "lastIndex=1" in records[0]
    session.cancel()
