"""Local bounded evidence, throttling and failure isolation; no live device/IO."""
import json
import logging
import threading

import numpy as np
import pytest

from gamepilot.core.image_codec import read_image_file
from gamepilot.nav import scan_diagnostics as diagnostics
from gamepilot.nav import store
from gamepilot.nav.canvas import Canvas
from gamepilot.nav.registration import Alignment, register, to_gray
from gamepilot.nav.stitcher import Outcome, Stitcher


@pytest.fixture(autouse=True)
def local_store(tmp_path, monkeypatch):
    monkeypatch.setattr(store, "maps_root", lambda: tmp_path / "地图")


def session(**kwargs):
    return diagnostics.ScanDiagnostics("a" * 32, "default", **kwargs)


def frame(seed=1):
    return np.random.default_rng(seed).integers(0, 256, (64, 64, 3), np.uint8)


def test_first_threshold_saves_native_frames_and_json_once():
    recorder = session(failure_threshold=2)
    old, current = frame(), frame(2)
    metadata = {"diagnostic": {"stage": "consensus", "candidate_count": 4}, "roi": [1, 2, 64, 64], "frameIndex": 8}
    recorder.observe(Outcome.UNALIGNED, old, current, metadata)
    assert recorder._worker is None
    old[:] = 0
    current[:] = 0
    metadata["roi"][0] = 999
    trigger = {"frameIndex": 9, "position": [10, 20], "diagnostic": {"stage": "overlap"}}
    recorder.observe(Outcome.UNALIGNED, frame(3), frame(4), trigger)
    assert recorder.wait(5)
    assert recorder.saved_path is not None
    payload = json.loads(recorder.saved_path.read_text(encoding="utf-8"))
    assert payload["metadata"]["frameIndex"] == 8
    assert payload["metadata"]["roi"] == [1, 2, 64, 64]
    assert payload["triggerFrameIndex"] == 9
    assert payload["triggerMetadata"] == trigger
    assert payload["failure_count"] == 2
    assert np.array_equal(read_image_file(recorder.directory / "reference.png"), frame())
    assert np.array_equal(read_image_file(recorder.directory / "current.png"), frame(2))
    worker = recorder._worker
    for _ in range(30):
        recorder.observe(Outcome.UNALIGNED, old, current, metadata)
    assert recorder._worker is worker
    assert len(list(recorder.directory.iterdir())) == 5  # Original pair + bounded native trace.


@pytest.mark.parametrize("outcome", [Outcome.WAITING, Outcome.UNCHANGED, Outcome.PLACED, Outcome.SKIPPED])
def test_nonfailure_breaks_streak(outcome):
    recorder = session(failure_threshold=2)
    image = frame()
    recorder.observe(Outcome.UNALIGNED, image, image, {"frameIndex": 1})
    assert recorder._pending is not None
    recorder.observe(outcome, image, image, {})
    assert recorder._pending is None
    recorder.observe(Outcome.UNALIGNED, frame(2), frame(3), {"frameIndex": 3})
    assert recorder._worker is None
    recorder.observe(Outcome.UNALIGNED, frame(4), frame(5), {"frameIndex": 4})
    assert recorder.wait(5)
    payload = json.loads(recorder.saved_path.read_text(encoding="utf-8"))
    assert payload["metadata"]["frameIndex"] == 3
    assert payload["triggerFrameIndex"] == 4
    assert np.array_equal(read_image_file(recorder.directory / "reference.png"), frame(2))
    assert np.array_equal(read_image_file(recorder.directory / "current.png"), frame(3))


def test_only_first_failure_copies_frames_and_logs_context(monkeypatch, caplog):
    copies = []
    original = diagnostics._snapshot
    def snapshot(image):
        copies.append(image)
        return original(image)
    monkeypatch.setattr(diagnostics, "_snapshot", snapshot)
    recorder = session(failure_threshold=8)
    metadata = {"frameIndex": 1, "referenceContext": {"frameIndex": 0},
                "diagnostic": {"position": [10, 20], "candidate_count": 2}}
    with caplog.at_level(logging.WARNING):
        for index in range(1, 9):
            recorder.observe(Outcome.UNALIGNED, frame(), frame(index + 1), metadata)
    assert recorder.wait(5)
    assert len(copies) == 2
    payload = json.loads(recorder.saved_path.read_text(encoding="utf-8"))
    assert payload["failure_count"] == 8
    assert "referenceContext" in caplog.text and "[10, 20]" in caplog.text


def test_slow_writer_is_background_single_job(monkeypatch):
    started, release = threading.Event(), threading.Event()
    original = diagnostics.write_image_file
    def slow(*args, **kwargs):
        started.set()
        assert release.wait(5)
        return original(*args, **kwargs)
    monkeypatch.setattr(diagnostics, "write_image_file", slow)
    recorder = session(failure_threshold=1)
    image = frame()
    try:
        recorder.observe(Outcome.UNALIGNED, image, image, {})
        assert started.wait(2)
        worker = recorder._worker
        recorder.observe(Outcome.UNALIGNED, image, image, {})
        assert recorder._worker is worker and worker.is_alive()
    finally:
        release.set()
        assert recorder.wait(5)


def test_write_error_never_escapes_and_is_not_retried(monkeypatch, caplog):
    calls = []
    def fail(*args, **kwargs):
        calls.append(args)
        raise OSError("read only")
    monkeypatch.setattr(diagnostics, "write_image_file", fail)
    recorder = session(failure_threshold=1)
    image = frame()
    with caplog.at_level(logging.WARNING):
        recorder.observe(Outcome.UNALIGNED, image, image, {})
        assert recorder.wait(5)
        recorder.observe(Outcome.UNALIGNED, image, image, {})
    assert len(calls) == 1
    assert recorder.write_error == "read only"
    assert recorder.saved_path is None
    assert sum("write failed" in record.message for record in caplog.records) == 1


def test_snapshot_error_is_isolated_and_logged_once(caplog):
    recorder = session(failure_threshold=1)
    invalid = np.zeros((10, 10), np.uint8)
    with caplog.at_level(logging.WARNING):
        recorder.observe(Outcome.UNALIGNED, invalid, invalid, {})
        recorder.observe(Outcome.UNALIGNED, invalid, invalid, {})
    assert recorder._worker is None
    assert "uint8 BGR" in recorder.write_error
    assert sum("diagnostics unavailable" in record.message for record in caplog.records) == 1


def test_snapshot_size_and_preserve_native_pixels():
    native = frame()
    assert np.array_equal(diagnostics._snapshot(native), native)
    big = np.zeros((24, 5000, 3), np.uint8)
    limited = diagnostics._snapshot(big)
    assert limited.shape == (20, 4096, 3)


def test_failure_logs_are_throttled(monkeypatch, caplog):
    monkeypatch.setattr(diagnostics.time, "monotonic", lambda: 10.0)
    recorder = session(failure_threshold=100)
    image = frame()
    with caplog.at_level(logging.WARNING):
        for _ in range(20):
            recorder.observe(Outcome.UNALIGNED, image, image, {"diagnostic": {"stage": "detail"}})
    assert sum("alignment rejected" in record.message for record in caplog.records) == 1


def test_startup_fingerprint_is_loaded_identity(caplog):
    with caplog.at_level(logging.INFO):
        session()
    fingerprint = diagnostics.algorithm_fingerprint()
    assert len(fingerprint["sha256"]) == 64
    assert all(path.endswith(".py") for path in fingerprint["modules"].values())
    fingerprint["constants"].clear()
    assert diagnostics.algorithm_fingerprint()["constants"]
    assert "fingerprint=" in caplog.text


def test_register_diagnostics_preserves_result():
    image = frame()
    canvas = Canvas()
    canvas.place(image, (0, 0))
    plain = register(canvas, to_gray(image), (0, 0))
    evidence = {}
    observed = register(canvas, to_gray(image), (0, 0), diagnostic=evidence)
    assert observed == plain
    assert evidence["stage"] == "accepted"
    assert evidence["candidate_count"] > 0
    empty = {}
    assert register(Canvas(), to_gray(image), (0, 0), diagnostic=empty) is None
    assert empty["stage"] == "no candidates"


def test_stitcher_reference_is_native_immutable_and_adjacent_reported(monkeypatch):
    from gamepilot.nav import stitcher as module
    image = frame()
    stitch = Stitcher()
    stitch.feed(image)
    reference = stitch.last_reference
    image[:] = 0
    assert np.array_equal(reference, frame())
    assert not reference.flags.writeable
    monkeypatch.setattr(module, "register", lambda *args, **kwargs: Alignment(1000, 1000, 1., 1.))
    evidence = {}
    assert stitch.feed(frame(2), diagnostic=evidence) is Outcome.UNALIGNED
    assert evidence["stage"] == "adjacent"
    assert stitch.last_reference is reference
