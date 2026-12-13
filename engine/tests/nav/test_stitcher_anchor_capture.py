"""Placement commits exactly one owned snapshot and descriptor extraction."""
import numpy as np

from gamepilot.nav import source_pose
from gamepilot.nav.stitcher import Outcome, Stitcher


def test_placement_extracts_anchor_features_once_and_preserves_snapshot(monkeypatch):
    calls = []
    original = source_pose.extract_features
    def observed(*args, **kwargs):
        calls.append(True)
        return original(*args, **kwargs)
    monkeypatch.setattr(source_pose, 'extract_features', observed)
    image = np.random.default_rng(113).integers(0, 256, (160, 180, 3), np.uint8)
    stitcher = Stitcher()
    assert stitcher.feed(image) is Outcome.PLACED
    assert len(calls) == 1
    anchor = stitcher._source_anchors[0]
    assert not anchor.gray.flags.writeable and anchor.gray.flags.owndata
    assert anchor._features is not None
    assert not np.shares_memory(anchor.gray, stitcher._last_gray)
    before = anchor.gray.copy()
    image[:] = 0
    stitcher._last_gray[:] = 0
    assert np.array_equal(anchor.gray, before)
