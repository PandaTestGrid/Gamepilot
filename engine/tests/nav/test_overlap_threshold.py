"""The native overlap gate uses the selected percentage, not a fixed quarter."""
from types import SimpleNamespace

import numpy as np
import pytest

from gamepilot.nav.registration import OVERLAP_THRESHOLD, _sample_score
from gamepilot.nav.scan import ScanSession


def test_native_sample_overlap_uses_selected_threshold():
    image = np.random.default_rng(12).integers(0, 255, (100, 100), dtype=np.uint8)
    seen = np.zeros((100, 100), bool)
    seen[:20] = True
    token = OVERLAP_THRESHOLD.set(.25)
    try:
        assert _sample_score(image, seen, image, 0, 0)[1] == -1
        OVERLAP_THRESHOLD.set(.15)
        assert _sample_score(image, seen, image, 0, 0)[1] > .99
    finally:
        OVERLAP_THRESHOLD.reset(token)


@pytest.mark.parametrize('value', [.09, .91, float('nan'), True, '25'])
def test_invalid_overlap_rejected(value):
    session = ScanSession(SimpleNamespace(), (0, 0, 1, 1))
    try:
        with pytest.raises(ValueError):
            session.set_min_overlap(value)
    finally:
        session.cancel()
