"""Ten seconds of native map dragging, with a 300ms consumer and 32-frame queue."""
from __future__ import annotations

import threading
import time
from types import SimpleNamespace

import cv2
import numpy as np

from gamepilot.core.frame import Frame
from gamepilot.nav.scan import ScanSession
from gamepilot.nav.stitcher import Outcome
from gamepilot.sessions.frame_subscribers import FrameSubscribers

from .test_scan import wait_until


def test_diagonal_620x448_30fps_ten_seconds_with_slow_native_matcher(monkeypatch) -> None:
    count, width, height, dx, dy = 300, 620, 448, 4, 3
    final_width, final_height = width + dx * (count - 1), height + dy * (count - 1)
    rng = np.random.default_rng(947)
    coarse = rng.integers(0, 255, (final_height // 4 + 1, final_width // 4 + 1, 3), np.uint8)
    scene = cv2.resize(coarse, (final_width, final_height), interpolation=cv2.INTER_LINEAR)
    subscribers = FrameSubscribers()

    def capture(index: int) -> Frame:
        image = scene[dy * index:dy * index + height, dx * index:dx * index + width].copy()
        return Frame(image=image, size=(width, height), index=index)

    source = SimpleNamespace(frame_subscribers=subscribers, _latest_frame=capture(0), _stop=threading.Event(), capture_error=None)
    session = ScanSession(source, (0, 0, 1, 1), poll_interval=.001)
    session._frame_buffer.max_frames = 32
    feed = session._stitcher.feed
    accepted = []
    peak_queue = 0

    def slow_feed(crop, **kwargs):
        time.sleep(.3)
        outcome = feed(crop, **kwargs)
        if outcome in (Outcome.PLACED, Outcome.UNCHANGED):
            accepted.append(session._stitcher.frame_rect[:2])
        return outcome

    monkeypatch.setattr(session._stitcher, "feed", slow_feed)
    session.start()

    def produce() -> None:
        nonlocal peak_queue
        deadline = time.perf_counter()
        for index in range(1, count):
            deadline += 1 / 30
            time.sleep(max(0, deadline - time.perf_counter()))
            source._latest_frame = capture(index)
            subscribers.publish(source._latest_frame)
            peak_queue = max(peak_queue, session.snapshot()["bufferFrames"])

    producer = threading.Thread(target=produce, daemon=True)
    producer.start()
    try:
        producer.join(timeout=12)
        assert not producer.is_alive()
        assert wait_until(lambda: session.snapshot()["sourceFrameIndex"] == count - 1 and session.snapshot()["bufferFrames"] == 0, timeout=12), session.snapshot()
        assert wait_until(lambda: session.snapshot()["width"] == final_width and session.snapshot()["height"] == final_height, timeout=3), session.snapshot()
        status = session.snapshot()
        assert status["active"] and status["error"] is None
        assert status["bufferDropped"] == 0 and status["bufferCoalesced"] > 0
        assert peak_queue <= 32
        assert accepted[-1] == (dx * (count - 1), dy * (count - 1))
        assert 1 < len(accepted) < count / 3
        # Native pixels within accepted coverage are exact; diagonal outer corners
        # are unknown, not fabricated. Every successive accepted crop overlaps.
        expected = np.zeros_like(scene)
        for x, y in accepted:
            expected[y:y + height, x:x + width] = scene[y:y + height, x:x + width]
        all_observed = np.zeros((final_height, final_width), bool)
        for index in range(count):
            all_observed[dy * index:dy * index + height, dx * index:dx * index + width] = True
        coverage = session._stitcher.coverage()
        missing = all_observed & ~coverage
        missing_count = int(missing.sum())
        print(f"diagonal coverage: missing={missing_count} observed={int(all_observed.sum())} ratio={missing_count / all_observed.sum():.6f} accepted={len(accepted)} peakQueue={peak_queue}")
        # Sparse diagonal keyframes leave explicit unknown boundary wedges, not
        # fabricated pixels. They must never introduce enclosed interior holes.
        components, _, stats, _ = cv2.connectedComponentsWithStats((~coverage).astype(np.uint8), 4)
        for component in range(1, components):
            x, y, w, h, _ = stats[component]
            assert x == 0 or y == 0 or x + w == final_width or y + h == final_height
        # Display alpha is exactly native observed coverage, including the wedges.
        import base64
        preview = cv2.imdecode(np.frombuffer(base64.b64decode(status["preview"].split(",", 1)[1]), np.uint8), cv2.IMREAD_UNCHANGED)
        assert preview.shape[2] == 4
        # Native complete image and coverage are authoritative; scaled previews
        # interpolate edges but must retain transparent unobserved outer corners.
        assert preview[0, -1, 3] == 0 and preview[-1, 0, 3] == 0
        image = session.stop()
        assert image.shape == (final_height, final_width, 3)
        assert np.array_equal(image, expected)
    finally:
        session.cancel()
        producer.join(timeout=2)
        session._thread.join(timeout=2)
    assert not producer.is_alive() and not session._thread.is_alive()
    assert not subscribers._callbacks
