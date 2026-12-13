"""Per-session candidate thresholds never leak into another registration."""
from types import SimpleNamespace

import numpy as np
import pytest

from gamepilot.nav.registration import MATCH_THRESHOLD, OVERLAP_THRESHOLD
from gamepilot.nav.scan import ScanSession
from gamepilot.nav.stitcher import Outcome, Stitcher


def test_threshold_scope_is_session_local(monkeypatch):
    a, b = Stitcher(), Stitcher()
    a.match_threshold = .35
    a.min_overlap = .4
    seen = []
    def feed(*args, **kwargs):
        seen.append((MATCH_THRESHOLD.get(), OVERLAP_THRESHOLD.get()))
        return Outcome.WAITING
    monkeypatch.setattr(a, '_feed_scoped', feed)
    monkeypatch.setattr(b, '_feed_scoped', feed)
    a.feed(np.zeros((20, 20, 3), np.uint8))
    b.feed(np.zeros((20, 20, 3), np.uint8))
    assert seen == [(.35, .4), (.5, .25)]
    assert OVERLAP_THRESHOLD.get() == .25
    assert MATCH_THRESHOLD.get() == .5


@pytest.mark.parametrize('value', [.29, .91, float('nan'), True, '0.5'])
def test_invalid_threshold_rejected(value):
    session = ScanSession(SimpleNamespace(), (0, 0, 1, 1))
    try:
        with pytest.raises(ValueError):
            session.set_match_threshold(value)
    finally:
        session.cancel()
