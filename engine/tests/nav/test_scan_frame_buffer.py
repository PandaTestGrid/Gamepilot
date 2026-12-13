"""Native ROI queue limits, ordering, ownership, and publisher fault isolation."""
from __future__ import annotations

import time
from types import SimpleNamespace

import numpy as np
import pytest

from gamepilot.nav.scan import ScanSession
from gamepilot.nav.scan_frame_buffer import NativeScanFrameBuffer
from gamepilot.sessions.frame_subscribers import FrameSubscribers


def frame(index: int, image: np.ndarray | None = None) -> SimpleNamespace:
    return SimpleNamespace(index=index, ts=time.time() - 10, image=np.full((100, 120, 3), index * 10, np.uint8) if image is None else image)


def test_roi_fifo_owns_native_pixels_and_rejects_late_seed() -> None:
    buffer = NativeScanFrameBuffer((.25, .2, .5, .6))
    image = frame(2).image
    buffer.offer(frame(2, image))
    buffer.offer(frame(1))  # seed raced capture; cannot enqueue out of order
    image[:] = 99
    buffer.offer(frame(3))
    assert buffer.snapshot() == {"frames": 2, "bytes": 2 * 60 * 60 * 3, "dropped": 0, "gaps": 0, "overflow": False}
    first, second = buffer.pop(), buffer.pop()
    assert first is not None and second is not None
    assert (first.index, second.index) == (2, 3)
    assert first.crop.shape == (60, 60, 3)
    assert np.all(first.crop == 20) and np.all(second.crop == 30)
    assert first.source_shape == (100, 120)
    assert not first.crop.flags.writeable
    assert buffer.snapshot()["bytes"] == 0


@pytest.mark.parametrize("limit", ["frames", "bytes"])
def test_capacity_pressure_keeps_freshest_pending_frame_and_scan_continues(limit: str) -> None:
    source = SimpleNamespace(frame_subscribers=FrameSubscribers(), _latest_frame=None)
    scan = ScanSession(source, (0, 0, 1, 1))
    scan._frame_buffer = NativeScanFrameBuffer(scan.roi, max_frames=10 if limit == "bytes" else 1, max_bytes=60_000 if limit == "bytes" else 100_000)
    scan._subscribe_frames()
    textured = np.random.default_rng(15).integers(0, 256, (100, 120, 3), dtype=np.uint8)
    source.frame_subscribers.publish(frame(1, textured))
    assert scan._consume_once()  # old native timestamp is valid queued work
    source.frame_subscribers.publish(frame(2))
    source.frame_subscribers.publish(frame(3))  # pressure evicts oldest, retaining fresh work
    assert [item.index for item in scan._frame_buffer.candidates()] == [3]
    assert scan._frame_buffer.gaps == 1
    assert scan._consume_once()
    state = scan.snapshot()
    assert state["state"] == "capturing" and state["sourceState"] == "connected"
    assert state["bufferFrames"] == 0 and state["bufferBytes"] == 0 and state["bufferDropped"] == 1
    assert source.frame_subscribers._callbacks
    assert not scan._stop.is_set()
    # Capacity is available again: the accepted native scene must be processed,
    # not permanently blocked by the earlier pressure event.
    source.frame_subscribers.publish(frame(4, textured))
    assert scan._consume_once()
    assert scan.snapshot()["lastOutcome"] == "unchanged"
    assert np.array_equal(scan.stop(), textured)


def test_publisher_isolates_fault_and_unsubscribe_is_idempotent() -> None:
    registry = FrameSubscribers()
    seen = []

    def bad(value: object) -> None:
        raise RuntimeError("faulty subscriber")

    registry.subscribe(bad)
    unsubscribe = registry.subscribe(lambda value: seen.append(value.index))
    registry.publish(frame(1))
    registry.publish(frame(2))
    unsubscribe()
    unsubscribe()
    registry.publish(frame(3))
    assert seen == [1, 2]
    assert not registry._callbacks


def test_pause_closes_old_queue_and_resume_resets_subscription() -> None:
    source = SimpleNamespace(frame_subscribers=FrameSubscribers(), _latest_frame=frame(1))
    scan = ScanSession(source, (0, 0, 1, 1))
    scan._subscribe_frames()
    assert scan._consume_once()
    old = scan._frame_buffer
    scan.set_paused(True)
    source.frame_subscribers.publish(frame(2))
    assert not source.frame_subscribers._callbacks and old.snapshot()["frames"] == 0
    scan.set_paused(False)
    source.frame_subscribers.publish(frame(3))
    assert scan._consume_once()
    scan.cancel()
    assert not source.frame_subscribers._callbacks
