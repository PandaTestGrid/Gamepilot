"""A published placement must be displayed before consuming the next sample."""
from types import SimpleNamespace

import numpy as np
import pytest

from gamepilot.nav.scan import ScanSession


def test_next_frame_waits_for_exact_display_receipt():
    image = np.random.default_rng(2).integers(0, 255, (64, 64, 3), dtype=np.uint8)
    source = SimpleNamespace(last_frame=image, index=1)
    scan = ScanSession(source, (0, 0, 1, 1), wait_for_display=True)
    try:
        assert scan._consume_once()
        assert scan.snapshot()['placed'] == 1
        source.index = 2
        assert not scan._consume_once()
        assert scan.snapshot()['state'] == 'waiting-display'
        scan.acknowledge_display(0)
        assert not scan._consume_once()
        with pytest.raises(ValueError):
            scan.acknowledge_display(2)
        scan.acknowledge_display(1)
        assert scan._consume_once()
        assert scan.snapshot()['frames'] == 2
        scan.acknowledge_display(0)  # Late receipts cannot revoke newer ones.
        source.index = 3
        assert scan._consume_once()  # Unchanged frames do not require a repaint.
    finally:
        scan.cancel()
