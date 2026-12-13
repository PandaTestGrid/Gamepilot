"""Pause RPC never queues indefinitely behind another session operation."""
from __future__ import annotations

import time
from typing import Any

import pytest

from gamepilot.protocol import METHOD_NAV_SCAN_PAUSE
from gamepilot.rpc import nav

from .test_scan import FakeDeviceSession, clean_scans, rpc
from .test_scan_lifecycle import start_ready

__all__ = ["clean_scans", "rpc"]


def test_pause_operation_lock_has_a_deadline(rpc: Any) -> None:
    methods, manager = rpc
    scan_id = start_ready(methods, manager)
    session = nav._SCANS[scan_id]
    session.operation_lock.acquire()
    try:
        began = time.perf_counter()
        with pytest.raises(ValueError, match="处理中"):
            methods[METHOD_NAV_SCAN_PAUSE]({"scanId": scan_id, "paused": True})
        assert time.perf_counter() - began < .2
    finally:
        session.operation_lock.release()


def test_repeated_same_pause_intent_does_not_invalidate_epoch() -> None:
    session = nav.scan.ScanSession(FakeDeviceSession(), (0, 0, 1, 1))
    initial = session._epoch
    session.set_paused(False)
    assert session._epoch == initial
    session.set_paused(True)
    paused = session._epoch
    session.set_paused(True)
    assert session._epoch == paused
    session.set_paused(False)
    resumed = session._epoch
    session.set_paused(False)
    assert session._epoch == resumed
    session.cancel()
