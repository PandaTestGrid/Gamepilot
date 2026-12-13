"""Large native static capture must drain within the unchanged 128MiB budget."""
from __future__ import annotations

import os
import threading
import time
from collections import Counter
from pathlib import Path
from types import SimpleNamespace

import cv2
import numpy as np
import pytest

from gamepilot.core.frame import Frame
from gamepilot.core.image_codec import read_image_file
from gamepilot.nav import scan as scan_module
from gamepilot.nav.scan import ScanSession
from gamepilot.sessions.frame_subscribers import FrameSubscribers

from .test_scan import wait_until


def _static_variants(private: bool) -> list[np.ndarray]:
    if private:
        root = os.environ.get("GAMEPILOT_REAL_REGISTRATION_FIXTURES")
        if not root:
            pytest.skip("Set GAMEPILOT_REAL_REGISTRATION_FIXTURES to private diagnostics root")
        base = Path(root) / "77dd43212bf14d7a907a567183704134" / "trace" / "15-2532.png"
        if not base.is_file():
            pytest.skip("Private 77dd static phone capture unavailable")
        image = read_image_file(base)
    else:
        image = np.full((1497, 696, 3), 246, np.uint8)
        for row, top in enumerate(range(20, 1450, 87)):
            cv2.putText(image, f"Device network setting {row:02d}", (22, top + 25),
                        cv2.FONT_HERSHEY_SIMPLEX, .7, (25, 25, 25), 1, cv2.LINE_AA)
            cv2.putText(image, f"Service {row * 173} is enabled on this device", (22, top + 56),
                        cv2.FONT_HERSHEY_SIMPLEX, .47, (120, 120, 120), 1, cv2.LINE_AA)
            cv2.line(image, (20, top + 73), (675, top + 73), (220, 220, 220), 1)
    assert image.shape == (1497, 696, 3)
    variants = []
    for quality in (91, 92, 93, 94, 95, 96, 97):
        ok, encoded = cv2.imencode(".jpg", image, [cv2.IMWRITE_JPEG_QUALITY, quality])
        assert ok
        decoded = cv2.imdecode(encoded, cv2.IMREAD_COLOR)
        decoded.flags.writeable = False
        variants.append(decoded)
    assert all(not np.array_equal(variants[index], variants[index + 1]) for index in range(6))
    return variants


@pytest.mark.parametrize("private", [False, True], ids=["public-large-settings", "private-77dd-phone"])
def test_large_static_roi_30fps_does_not_exhaust_byte_budget(private: bool, monkeypatch: pytest.MonkeyPatch) -> None:
    variants = _static_variants(private)
    count, width, height = 300, 696, 1497  # Ten seconds at 30fps; same 128MiB budget.
    subscribers = FrameSubscribers()
    source = SimpleNamespace(frame_subscribers=subscribers,
                             _latest_frame=Frame(image=variants[0], size=(width, height), index=0),
                             _stop=threading.Event(), capture_error=None)
    session = ScanSession(source, (0, 0, 1, 1), poll_interval=.001)
    assert session._frame_buffer is not None
    assert session._frame_buffer.max_frames == 8
    assert session._frame_buffer.max_bytes == 128 * 1024 * 1024
    samples = []
    attempts = []
    errors = []
    abort = threading.Event()
    feed = session._stitcher.feed

    def observed_feed(image, **kwargs):
        diagnostic = kwargs.setdefault("diagnostic", {})
        began = time.perf_counter()
        outcome = feed(image, **kwargs)
        attempts.append({"ms": (time.perf_counter() - began) * 1000,
                         "outcome": outcome.value, "diagnostic": dict(diagnostic)})
        return outcome

    monkeypatch.setattr(session._stitcher, "feed", observed_feed)
    selector = scan_module.candidate_offset
    offsets = []

    def observed_selector(frames, *, reference=None):
        offset = selector(frames, reference=reference)
        offsets.append(offset)
        return offset

    monkeypatch.setattr(scan_module, "candidate_offset", observed_selector)

    def produce():
        try:
            deadline = time.perf_counter()
            for index in range(1, count):
                deadline += 1 / 30
                if abort.wait(max(0, deadline - time.perf_counter())):
                    break
                frame = Frame(image=variants[index % len(variants)], size=(width, height), index=index)
                source._latest_frame = frame
                subscribers.publish(frame)
                samples.append(session.snapshot())
        except BaseException as error:
            errors.append(error)

    session.start()
    producer = threading.Thread(target=produce, daemon=True, name="large-static-native-stream")
    producer.start()
    try:
        producer.join(timeout=12)  # Ten-second producer plus startup margin; drain stays 3s.
        assert not producer.is_alive() and not errors
        # Source notifications stop, but consumer remains active to drain pending
        # frames. Calling pause here would clear the queue and hide backlog.
        assert wait_until(lambda: session.snapshot()["sourceFrameIndex"] == count - 1
                          and session.snapshot()["bufferFrames"] == 0, timeout=3), session.snapshot()
        status = session.snapshot()
        assert status["active"] and status["error"] is None
        # Realtime capture may skip startup samples while the first native frame
        # is prepared; it must stay bounded and catch the current source promptly.
        assert max(sample['bufferFrames'] for sample in samples) <= 8
        assert status["bufferFrames"] == status["bufferBytes"] == 0
        assert status["unaligned"] == 0
        assert status["placed"] == 1 and status["unchanged"] > 0
        assert offsets and set(offsets) == {0}
        assert session._stitcher.frame_rect == (0, 0, width, height)
        assert session._stitcher.image().shape == (height, width, 3)
        assert wait_until(lambda: session.snapshot()["width"] == width
                          and session.snapshot()["height"] == height, timeout=1)
        assert session.set_paused(True)["paused"]
        image = session.stop()
        assert image is not None and image.shape == (height, width, 3)
        assert np.array_equal(image, variants[0])  # Static inputs never repaint first-source pixels.
    finally:
        abort.set()
        session.cancel()
        producer.join(timeout=2)
        session._thread.join(timeout=2)
        times = [item["ms"] for item in attempts]
        print(f"large-static private={private} peakFrames={max((s['bufferFrames'] for s in samples), default=0)} "
              f"peakBytes={max((s['bufferBytes'] for s in samples), default=0)} "
              f"processed={len(attempts)} meanMs={np.mean(times) if times else 0:.2f} "
              f"maxMs={max(times, default=0):.2f} "
              f"selectorOffsets={dict(Counter(offsets))} "
              f"outcomes={dict(Counter(item['outcome'] for item in attempts))} "
              f"quarterQueue={[round(np.mean([s['bufferFrames'] for s in samples[start:start + max(1, len(samples) // 4)]]), 2) for start in range(0, len(samples), max(1, len(samples) // 4))]} "
              f"sourceIndex={session.snapshot()['sourceFrameIndex']} "
              f"lastDiagnostics={[item['diagnostic'] for item in attempts[-2:]]}")
    assert not producer.is_alive() and not session._thread.is_alive()
    assert not subscribers._callbacks
