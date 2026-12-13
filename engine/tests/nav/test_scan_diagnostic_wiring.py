"""Diagnostic wiring uses native crop/reference, never the resized preview."""
from __future__ import annotations

from unittest.mock import Mock

import numpy as np

from gamepilot.nav.scan import ScanSession

from .test_scan import FakeDeviceSession, world_texture


def test_diagnostics_receives_failed_native_pair_with_source_context():
    source = FakeDeviceSession()
    session = ScanSession(source, (0, 0, 1, 1), device_id='bound-device')
    observer = Mock()
    session._diagnostics = observer
    first = world_texture(100, 100, seed=1)
    source.push(first)
    session._consume_once()
    other = world_texture(100, 100, seed=2)
    source.push(other)
    session._consume_once()
    outcome, reference, current, metadata = observer.observe.call_args.args
    assert outcome.value == 'unaligned'
    np.testing.assert_array_equal(reference, first)
    np.testing.assert_array_equal(current, other)
    assert metadata['deviceId'] == 'bound-device'
    assert metadata['frameIndex'] == 2
    assert metadata['roi'] == (0, 0, 1, 1)
    assert metadata['diagnostic']
    session.cancel()
