"""Rolling pressure retains recent native intermediates, reports unverified gaps."""
import weakref
from types import SimpleNamespace

import numpy as np

from gamepilot.nav.scan_frame_buffer import MAX_BUFFER_FRAMES, NativeScanFrameBuffer


def offer(buffer, index, *, shape=(20, 30, 3)):
    buffer.offer(SimpleNamespace(index=index, ts=float(index), image=np.full(shape, (index * 10) % 256, np.uint8)))


def test_default_retains_latest_eight_native_frames_in_order():
    buffer = NativeScanFrameBuffer((0, 0, 1, 1))
    assert MAX_BUFFER_FRAMES == 8
    for index in range(100):
        offer(buffer, index)
        assert buffer.snapshot()['frames'] <= 8
    frames = buffer.candidates(100)
    assert [frame.index for frame in frames] == list(range(92, 100))
    assert all(np.all(frame.crop == (frame.index * 10) % 256) for frame in frames)
    assert all(not frame.crop.flags.writeable for frame in frames)
    assert buffer.snapshot()['dropped'] == 92
    assert buffer.gaps == 92 and buffer.coalesced == 0


def test_byte_pressure_releases_evicted_allocation_and_retains_latest():
    buffer = NativeScanFrameBuffer((0, 0, 1, 1), max_frames=8, max_bytes=3600)
    offer(buffer, 0)
    reference = weakref.ref(buffer.candidates()[0].crop)
    offer(buffer, 1)
    offer(buffer, 2)
    assert reference() is None
    assert [frame.index for frame in buffer.candidates()] == [1, 2]
    assert buffer.snapshot()['bytes'] == 3600
    assert buffer.snapshot()['dropped'] == 1
    buffer.acknowledge(1)
    assert buffer.snapshot()['bytes'] == 1800
    buffer.clear()
    assert buffer.snapshot()['bytes'] == 0


def test_shared_allocation_reaccounted_when_last_old_reference_evicted():
    buffer = NativeScanFrameBuffer((0, 0, 1, 1), max_frames=2, max_bytes=3600)
    for index in range(30):
        buffer.offer(SimpleNamespace(index=index, ts=float(index), image=np.full((20, 30, 3), (index % 2) * 10, np.uint8)))
        assert buffer.snapshot()['bytes'] == min(index + 1, 2) * 1800
    assert [frame.index for frame in buffer.candidates()] == [28, 29]


def test_oversized_incoming_frame_preserves_usable_pending_bridges():
    buffer = NativeScanFrameBuffer((0, 0, 1, 1), max_bytes=3600)
    offer(buffer, 1)
    offer(buffer, 2, shape=(100, 100, 3))
    assert [frame.index for frame in buffer.candidates()] == [1]
    assert buffer.snapshot()['dropped'] == 1 and buffer.gaps == 1
    assert buffer.snapshot()['bytes'] == 1800


def test_inflight_old_frame_ack_does_not_remove_newer_pending_frames():
    buffer = NativeScanFrameBuffer((0, 0, 1, 1), max_frames=2)
    offer(buffer, 0)
    inflight = buffer.candidates()[0]
    offer(buffer, 1)
    offer(buffer, 2)
    assert np.all(inflight.crop == 0)  # Consumer's immutable native evidence remains alive.
    assert buffer.acknowledge(inflight.index) == 0
    assert [frame.index for frame in buffer.candidates()] == [1, 2]
