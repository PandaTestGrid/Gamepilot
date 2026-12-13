"""Rolling pressure retains recent bridges and never authorizes an unverified gap."""
from __future__ import annotations

from types import SimpleNamespace

import numpy as np

from gamepilot.core.frame import Frame
from gamepilot.nav.scan import ScanSession
from gamepilot.nav.scan_frame_buffer import NativeScanFrameBuffer
from gamepilot.sessions.frame_subscribers import FrameSubscribers


def session_and_publish():
    subscribers = FrameSubscribers()
    source = SimpleNamespace(frame_subscribers=subscribers, _latest_frame=None)
    scan = ScanSession(source, (0, 0, 1, 1))
    scan._frame_buffer = NativeScanFrameBuffer(scan.roi, max_frames=2)
    scan._subscribe_frames()

    def publish(index, image):
        subscribers.publish(Frame(image=image.copy(), size=(image.shape[1], image.shape[0]), index=index))

    return scan, publish


def test_pressure_retains_fifo_then_recovers_verified_motion():
    scene = np.random.default_rng(913).integers(0, 256, (140, 160, 3), dtype=np.uint8)
    scan, publish = session_and_publish()
    try:
        publish(0, scene[:96])
        assert scan._consume_once()
        publish(1, scene[10:106])
        publish(2, scene[20:116])
        publish(3, scene[30:126])  # oldest pending evicted; latest intermediates retained
        assert [frame.index for frame in scan._frame_buffer.candidates()] == [2, 3]
        assert scan.snapshot()['bufferDropped'] == 1
        while scan._frame_buffer.snapshot()['frames']:
            assert scan._consume_once()
        publish(4, scene[40:136])
        assert scan._consume_once()
        assert scan._stitcher.frame_rect == (0, 40, 160, 96)
        assert scan.snapshot()['unaligned'] == 0
        assert not scan._stop.is_set()
        assert np.array_equal(scan.stop(), scene[:136])
    finally:
        scan.cancel()


def test_pressure_gap_cannot_append_unrelated_pixels_and_can_return_to_anchor():
    rng = np.random.default_rng(914)
    scene = rng.integers(0, 256, (116, 160, 3), dtype=np.uint8)
    unrelated = rng.integers(0, 256, (96, 160, 3), dtype=np.uint8)
    scan, publish = session_and_publish()
    try:
        publish(0, scene[:96])
        assert scan._consume_once()
        publish(1, scene[10:106])
        publish(2, scene[20:116])
        publish(3, unrelated)
        while scan._frame_buffer.snapshot()['frames']:
            assert scan._consume_once()
        before = scan._stitcher.image().copy()
        publish(4, unrelated)
        assert not scan._consume_once()  # Exact repeat was already rejected, not placed.
        assert scan.snapshot()['lastOutcome'] == 'unaligned'
        assert np.array_equal(scan._stitcher.image(), before)
        assert not scan._stop.is_set()
        publish(5, scene[20:116])
        assert scan._consume_once()
        assert scan.snapshot()['lastOutcome'] == 'unchanged'
        assert np.array_equal(scan.stop(), before)
    finally:
        scan.cancel()
