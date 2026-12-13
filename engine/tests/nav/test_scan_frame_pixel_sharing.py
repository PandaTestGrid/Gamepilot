"""Sharing saves allocations, never FIFO work or native overlap evidence."""
from __future__ import annotations

import gc
import weakref
from types import SimpleNamespace

import numpy as np

from gamepilot.nav import scan_frame_buffer
from gamepilot.nav.scan_frame_buffer import NativeScanFrameBuffer, ScanFrame


def offer(buffer, index, image):
    buffer.offer(SimpleNamespace(index=index, ts=float(index), image=image))


def test_nonadjacent_exact_pixels_share_budget_but_preserve_every_frame():
    a = np.zeros((20, 30, 3), np.uint8)
    b = a.copy()
    b[3, 5] = 10
    buffer = NativeScanFrameBuffer((0, 0, 1, 1), max_bytes=2 * a.nbytes)
    for index, image in enumerate((a, b, a.copy(), b.copy())):
        offer(buffer, index, image)
    assert buffer.snapshot() == {"frames": 4, "bytes": 2 * a.nbytes, "dropped": 0, "gaps": 0, "overflow": False}
    frames = buffer.candidates()
    assert [frame.index for frame in frames] == list(range(4))
    assert frames[0].crop is frames[2].crop
    assert frames[1].crop is frames[3].crop
    assert buffer.coalesced == 0
    buffer.acknowledge(1)
    assert buffer.snapshot()["bytes"] == 2 * a.nbytes
    buffer.pop()
    assert buffer.snapshot()["bytes"] == a.nbytes
    buffer.pop()
    assert buffer.snapshot()["bytes"] == 0


def test_hash_collision_does_not_share_or_discard_distinct_bridge(monkeypatch):
    monkeypatch.setattr(scan_frame_buffer, "pixel_digest", lambda image: b"collision")
    buffer = NativeScanFrameBuffer((0, 0, 1, 1))
    for index in range(3):
        image = np.zeros((20, 30, 3), np.uint8)
        image[1, index] = index * 10
        offer(buffer, index, image)
    frames = buffer.candidates()
    assert buffer.snapshot()["bytes"] == 3 * frames[0].crop.nbytes
    assert len({id(frame.crop) for frame in frames}) == 3
    assert [frame.index for frame in frames] == [0, 1, 2]


def test_unique_pixels_still_enforce_original_byte_limit():
    buffer = NativeScanFrameBuffer((0, 0, 1, 1), max_bytes=3600)
    for index in range(3):
        offer(buffer, index, np.full((20, 30, 3), index * 10, np.uint8))
    assert buffer.snapshot() == {"frames": 2, "bytes": 3600, "dropped": 1, "gaps": 1, "overflow": False}
    assert [frame.index for frame in buffer.candidates()] == [1, 2]
    assert buffer.gaps == 1
    buffer.acknowledge(2)
    offer(buffer, 3, np.full((20, 30, 3), 3, np.uint8))
    assert [frame.index for frame in buffer.candidates()] == [3]
    assert buffer.snapshot()["bytes"] == 1800


def test_close_releases_pool_and_last_anchor():
    buffer = NativeScanFrameBuffer((0, 0, 1, 1))
    for index in range(3):
        offer(buffer, index, np.full((20, 30, 3), index * 10, np.uint8))
    references = [weakref.ref(frame.crop) for frame in buffer.candidates()]
    buffer.close()
    gc.collect()
    assert all(reference() is None for reference in references)
    assert buffer.snapshot()["bytes"] == 0


def test_clear_releases_anchor_and_readmits_same_pixels_at_new_index():
    buffer = NativeScanFrameBuffer((0, 0, 1, 1))
    image = np.zeros((20, 30, 3), np.uint8)
    offer(buffer, 1, image)
    reference = weakref.ref(buffer.candidates()[0].crop)
    buffer.clear()
    assert reference() is None
    offer(buffer, 1, image)  # Clearing must not undo monotonic source order.
    assert buffer.snapshot()["frames"] == 0
    offer(buffer, 2, image)
    assert [frame.index for frame in buffer.candidates()] == [2]


def test_thumbnail_is_cached_and_read_only():
    frame = ScanFrame(0, 0.0, (100, 120), np.zeros((100, 120, 3), np.uint8))
    assert frame.thumbnail is frame.thumbnail
    assert not frame.thumbnail.flags.writeable
