"""Public large-ROI stream: genuine motion commits before stationary JPEG inputs."""
from __future__ import annotations

import threading
import time
from collections import Counter
from types import SimpleNamespace

import cv2
import numpy as np
import pytest

from gamepilot.core.frame import Frame
from gamepilot.nav.scan import ScanSession
from gamepilot.sessions.frame_subscribers import FrameSubscribers

from .test_scan import wait_until


def mixed_static_inputs() -> tuple[np.ndarray, np.ndarray, list[np.ndarray]]:
    page = np.full((2100, 696, 3), 246, np.uint8)
    for row, top in enumerate(range(20, 2050, 87)):
        cv2.putText(page, f"Device network setting {row:02d}", (22, top + 25),
                    cv2.FONT_HERSHEY_SIMPLEX, .7, (25, 25, 25), 1, cv2.LINE_AA)
        cv2.putText(page, f"Service {row * 173} enabled on device", (22, top + 56),
                    cv2.FONT_HERSHEY_SIMPLEX, .47, (120, 120, 120), 1, cv2.LINE_AA)
        cv2.line(page, (20, top + 73), (675, top + 73), (220, 220, 220), 1)
        cv2.rectangle(page, (600, top + 15), (660, top + 39), (160, 160, 160), -1)
        cv2.circle(page, (614 if row % 2 else 646, top + 27), 10, (250, 250, 250), -1)
    first = page[:1497].copy()
    second_native = page[352:1849].copy()
    variants = []
    for quality in (91, 92, 93, 94, 95, 96, 97):
        ok, encoded = cv2.imencode('.jpg', second_native, [cv2.IMWRITE_JPEG_QUALITY, quality])
        assert ok
        image = cv2.imdecode(encoded, cv2.IMREAD_COLOR)
        image.flags.writeable = False
        variants.append(image)
    assert all(not np.array_equal(variants[i], variants[i + 1]) for i in range(6))
    return first, variants[3], variants


def test_large_mixed_canvas_static_30fps_preserves_every_native_frame(monkeypatch: pytest.MonkeyPatch) -> None:
    first, second, variants = mixed_static_inputs()
    width, height, count = 696, 1497, 300  # Ten seconds of real 30fps capture.
    subscribers = FrameSubscribers()
    source = SimpleNamespace(frame_subscribers=subscribers,
                             _latest_frame=Frame(image=first, size=(width, height), index=0),
                             _stop=threading.Event(), capture_error=None)
    session = ScanSession(source, (0, 0, 1, 1), poll_interval=.001)
    assert session._frame_buffer.max_frames == 8
    assert session._frame_buffer.max_bytes == 128 * 1024 * 1024
    attempts, samples, errors = [], [], []
    abort = threading.Event()
    original_feed = session._stitcher.feed

    def observe(image, **kwargs):
        began = time.perf_counter()
        outcome = original_feed(image, **kwargs)
        attempts.append((outcome.value, (time.perf_counter() - began) * 1000))
        return outcome

    monkeypatch.setattr(session._stitcher, 'feed', observe)

    def publish(index, image):
        frame = Frame(image=image, size=(width, height), index=index)
        source._latest_frame = frame
        subscribers.publish(frame)

    def produce():
        try:
            deadline = time.perf_counter()
            for offset in range(count):
                deadline += 1 / 30
                if abort.wait(max(0, deadline - time.perf_counter())):
                    break
                publish(offset + 2, variants[offset % len(variants)])
                samples.append(session.snapshot())
        except BaseException as error:
            errors.append(error)

    producer = threading.Thread(target=produce, daemon=True, name='mixed-canvas-static-native-stream')
    session.start()
    try:
        assert wait_until(lambda: session.snapshot()['placed'] == 1)
        publish(1, second)
        assert wait_until(lambda: session.snapshot()['placed'] == 2), session.snapshot()
        assert session._stitcher.frame_rect == (0, 352, width, height)
        native, covered = session._stitcher._canvas.crop_native(0, 352, width, height)
        assert covered.all() and not np.array_equal(native, session._stitcher.last_reference)
        expected = np.concatenate((first, second[height - 352:]), axis=0)
        assert np.array_equal(session._stitcher.image(), expected)
        producer.start()
        producer.join(timeout=12)  # Producer startup margin only; drain remains three seconds.
        assert not producer.is_alive() and not errors
        assert wait_until(lambda: session.snapshot()['sourceFrameIndex'] == count + 1
                          and session.snapshot()['bufferFrames'] == 0, timeout=3), session.snapshot()
        status = session.snapshot()
        assert status['active'] and status['error'] is None
        assert status['bufferDropped'] == 0
        assert status['bufferFrames'] == status['bufferBytes'] == 0
        assert status['unaligned'] == 0
        assert status['placed'] == 2 and status['unchanged'] == count
        assert len(attempts) == count + 2
        assert session._stitcher.frame_rect == (0, 352, width, height)
        assert session._stitcher.coverage().all()
        assert session.set_paused(True)['paused']
        assert np.array_equal(session.stop(), expected)
    finally:
        abort.set()
        session.cancel()
        if producer.ident is not None:
            producer.join(timeout=2)
        session._thread.join(timeout=2)
        print(f"mixed-static outcomes={dict(Counter(item[0] for item in attempts))} "
              f"meanMs={np.mean([item[1] for item in attempts]) if attempts else 0:.2f} "
              f"warmMeanMs={np.mean([item[1] for item in attempts[2:]]) if len(attempts) > 2 else 0:.2f} "
              f"quarterQueue={[round(float(np.mean([s['bufferFrames'] for s in samples[start:start + 75]])), 2) for start in range(0, len(samples), 75)]} "
              f"peakFrames={max((s['bufferFrames'] for s in samples), default=0)} "
              f"peakBytes={max((s['bufferBytes'] for s in samples), default=0)} "
              f"sourceIndex={session.snapshot()['sourceFrameIndex']}")
    assert not session._thread.is_alive() and not subscribers._callbacks
