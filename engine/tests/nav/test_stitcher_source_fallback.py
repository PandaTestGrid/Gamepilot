"""Source fallback must not override verified canvas ambiguity."""
import numpy as np
import pytest

from gamepilot.nav import stitcher as module
from gamepilot.nav.registration import Alignment
from gamepilot.nav.source_pose import PoseEstimate, PoseHypothesis, SourceAnchor
from gamepilot.nav.stitcher import Outcome, Stitcher


def test_source_fallback_never_runs_after_canvas_ambiguity(monkeypatch):
    scene = np.random.default_rng(880).integers(0, 256, (230, 220, 3), np.uint8)
    stitcher = Stitcher()
    assert stitcher.feed(scene[:180]) is Outcome.PLACED
    monkeypatch.setattr(module, 'exact_native_position', lambda *args: None)
    monkeypatch.setattr(module, 'estimate_pose', lambda *args: PoseEstimate('insufficient', None, (), ()))
    def ambiguous(*args, diagnostic, **kwargs):
        diagnostic['stage'] = 'ambiguous'
        return None
    def forbidden(*args, **kwargs):
        raise AssertionError('Source-only search cannot erase verified canvas ambiguity')
    monkeypatch.setattr(module, 'register', ambiguous)
    monkeypatch.setattr(module, 'register_source_frame', forbidden)
    assert stitcher.feed(scene[30:210]) is Outcome.UNALIGNED
    assert stitcher.last_diagnostic['stage'] == 'ambiguous'
    assert stitcher.placed == 1


@pytest.mark.parametrize('anchor_count', [1, 2])
def test_single_verified_global_phase_vetoes_adjacent_integer_rounding(monkeypatch, anchor_count):
    scene = np.random.default_rng(881).integers(0, 256, (230, 220, 3), np.uint8)
    stitcher = Stitcher()
    assert stitcher.feed(scene[:180]) is Outcome.PLACED
    before = stitcher.image().copy()
    monkeypatch.setattr(module, 'exact_native_position', lambda *args: None)
    if anchor_count == 2:
        stitcher._source_anchors = (*stitcher._source_anchors,
                                   SourceAnchor.capture(2, stitcher._last_gray, (0., 0.)))
    hypothesis = PoseHypothesis(1, (0., 30.7), .96, .91)
    monkeypatch.setattr(module, 'estimate_pose',
                        lambda *args: PoseEstimate('insufficient', None, (), (hypothesis,)))
    def consensus(*args, diagnostic, **kwargs):
        diagnostic['stage'] = 'consensus'
        return None
    monkeypatch.setattr(module, 'register', consensus)
    monkeypatch.setattr(module, 'register_source_frame',
                        lambda *args, **kwargs: (Alignment(0, 30, .99, .8), {'stage': 'accepted'}))
    assert stitcher.feed(scene[30:210]) is Outcome.UNALIGNED
    assert stitcher.last_diagnostic['adjacent_source_stage'] == 'source-pose-conflict'
    assert stitcher.placed == 1
    assert np.array_equal(stitcher.image(), before)
