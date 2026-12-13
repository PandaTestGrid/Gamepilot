"""Blank frames mean missing position evidence, not a user capture error."""
from __future__ import annotations

import numpy as np

from gamepilot.nav.scan import ScanSession
from gamepilot.nav.stitcher import MAX_FAILURES, Outcome, Stitcher

from .test_scan import FakeDeviceSession, world_texture


def test_blank_interval_preserves_result_and_recovers_from_last_accepted_frame():
    world = world_texture(240, 160)
    target = Stitcher()
    assert target.feed(world[:, :160]) is Outcome.PLACED
    before = target.image()
    for _ in range(MAX_FAILURES + 3):
        assert target.feed(np.full((160, 160, 3), 255, np.uint8)) is Outcome.WAITING
    assert target.error is None
    assert target.placed == 1
    np.testing.assert_array_equal(target.image(), before)
    assert target.feed(world[:, 20:180]) is Outcome.PLACED
    np.testing.assert_array_equal(target.image(), world[:, :180])


def test_scan_reports_waiting_content_without_counting_alignment_failure():
    source = FakeDeviceSession()
    session = ScanSession(source, (0, 0, 1, 1))
    source.push(world_texture(100, 100))
    session._consume_once()
    before = session.snapshot()
    for _ in range(MAX_FAILURES + 1):
        source.push(np.full((100, 100, 3), 255, np.uint8))
        session._consume_once()
    status = session.snapshot()
    assert status['lastOutcome'] == 'waiting-content'
    assert status['active']
    assert status['unaligned'] == 0
    assert status['error'] is None
    assert status['preview'] == before['preview']
    session.cancel()
