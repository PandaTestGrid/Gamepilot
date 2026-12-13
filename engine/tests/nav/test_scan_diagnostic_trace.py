"""Bounded local native trace includes successful anchors and failure bridge order."""
from __future__ import annotations

import json

import numpy as np

from gamepilot.core.image_codec import read_image_file
from gamepilot.nav import scan_diagnostics as diagnostics
from gamepilot.nav import store


def test_trace_preserves_native_order_and_success_before_failure(tmp_path, monkeypatch):
    monkeypatch.setattr(store, "maps_root", lambda: tmp_path)
    recorder = diagnostics.ScanDiagnostics("b" * 32, "default", failure_threshold=8)
    expected = {}
    for index in range(24):
        image = np.full((64, 80, 3), index, np.uint8)
        expected[index] = image.copy()
        image.flags.writeable = False
        recorder.observe("placed" if index < 16 else "unaligned", expected[max(0, index - 1)], image,
                         {"frameIndex": index * 3, "position": [0, index * 4, 80, 64], "diagnostic": {"stage": "placed" if index < 16 else "overlap"}})
    assert recorder.wait(5)
    assert not recorder._trace and recorder._trace_bytes == 0
    payload = json.loads((recorder.directory / "trace.json").read_text(encoding="utf-8"))
    assert payload["source_indices"] == list(range(24, 72, 3))
    assert payload["frames"][7]["outcome"] == "placed"
    assert payload["frames"][8]["outcome"] == "unaligned"
    for index, entry in enumerate(payload["frames"], start=8):
        assert entry["native_shape"] == [64, 80, 3]
        assert np.array_equal(read_image_file(recorder.directory / entry["file"]), expected[index])
    metadata = json.loads(recorder.saved_path.read_text(encoding="utf-8"))
    assert metadata["trace"]["count"] == 16
    assert metadata["metadata"]["frameIndex"] == 48  # First failure, not trigger.


def test_trace_budget_and_immutable_reference_ownership(monkeypatch):
    monkeypatch.setattr(diagnostics, "MAX_TRACE_BYTES", 2 * 10 * 10 * 3)
    recorder = diagnostics.ScanDiagnostics("c" * 32, "default")
    frozen = np.ones((10, 10, 3), np.uint8)
    frozen.flags.writeable = False
    recorder.observe("placed", None, frozen, {"frameIndex": 0})
    assert recorder._trace[0][0] is frozen
    writable = np.full((10, 10, 3), 2, np.uint8)
    recorder.observe("placed", None, writable, {"frameIndex": 1})
    writable[:] = 9
    assert np.all(recorder._trace[-1][0] == 2)
    recorder.observe("placed", None, np.full((10, 10, 3), 3, np.uint8), {"frameIndex": 2})
    assert len(recorder._trace) == 2 and recorder._trace_bytes == 600
    assert [entry[1]["metadata"]["frameIndex"] for entry in recorder._trace] == [1, 2]


def test_trace_write_failure_consumes_budget_and_releases_pending(tmp_path, monkeypatch):
    monkeypatch.setattr(store, "maps_root", lambda: tmp_path)

    def fail(*args):
        raise OSError("full disk")

    monkeypatch.setattr(diagnostics, "write_image_file", fail)
    recorder = diagnostics.ScanDiagnostics("d" * 32, "default", failure_threshold=1)
    image = np.ones((32, 32, 3), np.uint8)
    recorder.observe("unaligned", image, image, {"frameIndex": 1})
    assert recorder.wait(5)
    assert recorder.write_error == "full disk"
    assert not recorder._trace and recorder._trace_bytes == 0 and recorder._pending is None
    worker = recorder._worker
    recorder.observe("placed", image, image, {"frameIndex": 2})
    assert recorder._worker is worker and not recorder._trace
