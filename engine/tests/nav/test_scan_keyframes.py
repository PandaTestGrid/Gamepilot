"""Conservative coalescing never makes thumbnail evidence a placement decision."""
from __future__ import annotations

import time
from types import SimpleNamespace

import numpy as np

from gamepilot.nav.scan_frame_buffer import NativeScanFrameBuffer, ScanFrame
from gamepilot.nav.scan_keyframes import candidate_offset


def test_exact_duplicate_coalesces_without_copy_or_capacity_pressure() -> None:
    buffer = NativeScanFrameBuffer((0, 0, 1, 1), max_frames=2)
    image = np.random.default_rng(3).integers(0, 255, (100, 100, 3), np.uint8)
    for index in range(200):
        buffer.offer(SimpleNamespace(index=index, ts=time.time(), image=image))
    assert buffer.snapshot()["frames"] == 1
    assert buffer.snapshot()["overflow"] is False
    assert buffer.coalesced == 199
    assert buffer.last_arrived is not None
    # A difference outside the sample grid MUST retain the distinct native frame.
    changed = image.copy()
    changed[3, 3] ^= 255
    buffer.offer(SimpleNamespace(index=200, ts=time.time(), image=changed))
    assert buffer.snapshot()["frames"] == 2
    assert buffer.coalesced == 199


def test_monotonic_segment_proposes_but_turn_or_reverse_retains_bridge() -> None:
    world = np.random.default_rng(8).integers(0, 255, (400, 400, 3), np.uint8)

    def frames(positions: list[tuple[int, int]]) -> tuple[ScanFrame, ...]:
        return tuple(ScanFrame(i, time.time(), (192, 192), world[y:y + 192, x:x + 192].copy()) for i, (x, y) in enumerate(positions))

    assert candidate_offset(frames([(0, 0), (0, 6), (0, 12), (0, 18)])) == 3
    assert candidate_offset(frames([(0, 0), (0, 6), (6, 6)])) == 1
    assert candidate_offset(frames([(0, 0), (0, 6), (0, 0)])) == 1
    blank = tuple(ScanFrame(i, time.time(), (192, 192), np.zeros((192, 192, 3), np.uint8)) for i in range(3))
    assert candidate_offset(blank) == 0


def test_acknowledge_drops_only_accepted_prefix() -> None:
    buffer = NativeScanFrameBuffer((0, 0, 1, 1))
    for index in range(5):
        buffer.offer(SimpleNamespace(index=index, ts=time.time(), image=np.full((10, 10, 3), index * 10, np.uint8)))
    assert len(buffer.candidates(32)) == 5
    assert buffer.snapshot()["frames"] == 5
    assert buffer.acknowledge(2) == 3
    assert [frame.index for frame in buffer.candidates()] == [3, 4]
    assert buffer.coalesced == 2
