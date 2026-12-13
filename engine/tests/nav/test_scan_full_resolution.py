"""Real capture-size regression: do not only exercise tiny 100px fixtures."""
from __future__ import annotations

import time

import cv2
import numpy as np

from gamepilot.nav.scan import ScanSession

from .test_scan import FakeDeviceSession


def test_full_resolution_scan_publishes_each_small_move_before_stop():
    rng = np.random.default_rng(812)
    # Smooth texture approximates image content while retaining nonperiodic landmarks.
    world = rng.integers(0, 256, (1731, 1483, 3), dtype=np.uint8)
    world = cv2.GaussianBlur(world, (5, 5), 0)
    source = FakeDeviceSession()
    scan = ScanSession(source, (0, 0, 1, 1))
    previous = None
    for offset in (0, 15, 30):
        source.push(world[offset:offset + 1611, offset:offset + 1363])
        began = time.perf_counter()
        assert scan._consume_once()
        elapsed = time.perf_counter() - began
        status = scan.snapshot()
        assert status['active']
        assert status['placed'] == offset // 15 + 1
        assert status['width'] == 1363 + offset
        assert status['height'] == 1611 + offset
        assert status['preview'] != previous
        previous = status['preview']
        # Generous regression ceiling, not a claim of a hard real-time SLA.
        assert elapsed < 2.0, f'Full-resolution capture took {elapsed:.3f}s'
    assert scan.stop().shape == (1641, 1393, 3)


def test_scene_switch_does_not_claim_unchanged_or_replace_accumulated_map():
    rng = np.random.default_rng(59)
    source = FakeDeviceSession()
    scan = ScanSession(source, (0, 0, 1, 1))
    source.push(rng.integers(0, 256, (1611, 1363, 3), dtype=np.uint8))
    scan._consume_once()
    before = scan.snapshot()
    source.push(rng.integers(0, 256, (1611, 1363, 3), dtype=np.uint8))
    began = time.perf_counter()
    scan._consume_once()
    assert time.perf_counter() - began < 2.0
    after = scan.snapshot()
    assert after['lastOutcome'] == 'unaligned'
    assert after['placed'] == 1
    assert after['preview'] == before['preview']
    scan.cancel()
