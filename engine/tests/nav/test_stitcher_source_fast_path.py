"""Unique independent source evidence avoids redundant global searches."""
from types import SimpleNamespace

import cv2
import numpy as np
import pytest

from gamepilot.nav import stitcher as module
from gamepilot.nav.source_pose import SourceAnchor
from gamepilot.nav.stitcher import Outcome, Stitcher


@pytest.fixture(autouse=True)
def source_branch_only(monkeypatch):
    # These tests fabricate source estimates to exercise their orchestration.
    # Independent exact-native BGR proof has its own real-pixel tests.
    monkeypatch.setattr(module, 'exact_native_position', lambda *args: None)
    monkeypatch.setattr(module, 'register_source_frame', lambda *args, **kwargs: (None, {}))


def prepared():
    scene = np.random.default_rng(207).integers(0, 256, (200, 180, 3), np.uint8)
    stitcher = Stitcher()
    assert stitcher.feed(scene[:140]) is Outcome.PLACED
    gray = cv2.cvtColor(scene[5:145], cv2.COLOR_BGR2GRAY)
    stitcher._source_anchors = (*stitcher._source_anchors, SourceAnchor.capture(2, gray, (0., 5.)))
    return stitcher, scene


def evidence(status='unique', pose=(0., 20.)):
    return SimpleNamespace(status=status, pose=pose, anchor_ids=(1, 2),
                           hypotheses=(SimpleNamespace(score=.99),))


def test_unique_sources_and_strict_canvas_skip_global_search(monkeypatch):
    stitcher, scene = prepared()
    def forbidden(*args, **kwargs):
        raise AssertionError('Strict candidate + independent source cluster needs no global search')
    monkeypatch.setattr(module, 'estimate_pose', lambda *args: evidence())
    monkeypatch.setattr(module, 'register', forbidden)
    assert stitcher.feed(scene[20:160]) is Outcome.PLACED
    assert stitcher.frame_rect[:2] == (0, 20)
    assert stitcher.last_diagnostic['source_fast_path']


def test_actual_unrelated_source_content_cannot_confirm_wrong_integer():
    from gamepilot.nav.source_pose import estimate_pose
    stitcher, scene = prepared()
    current = cv2.cvtColor(scene[20:160], cv2.COLOR_BGR2GRAY)
    result = estimate_pose(stitcher._source_anchors, current)
    # This small high-frequency fixture may conservatively lack two passing
    # anchor votes; it must never produce the adjacent wrong-integer pose.
    if result.status == 'unique':
        assert abs(result.pose[1] - 20) < .25
        assert abs(result.pose[1] - 21) > .55
    unrelated = np.random.default_rng(815).integers(0, 256, current.shape, np.uint8)
    assert estimate_pose(stitcher._source_anchors, unrelated).status != 'unique'


def test_source_ambiguity_is_terminal_without_global_search(monkeypatch):
    stitcher, scene = prepared()
    monkeypatch.setattr(module, 'estimate_pose', lambda *args: evidence('ambiguous', None))
    def forbidden(*args, **kwargs):
        raise AssertionError('Known source ambiguity is a hard rejection')
    monkeypatch.setattr(module, 'register', forbidden)
    assert stitcher.feed(scene[20:160]) is Outcome.UNALIGNED
    assert stitcher.last_diagnostic['stage'] == 'ambiguous'


def test_speculative_insufficient_skips_global_and_preserves_all_committed_state(monkeypatch):
    stitcher, scene = prepared()
    anchors = stitcher._source_anchors
    records = stitcher._canvas_sources.records
    reference = stitcher.last_reference
    diagnostic = stitcher.last_diagnostic
    count = stitcher.frames
    before = stitcher.image().copy()
    monkeypatch.setattr(module, 'estimate_pose', lambda *args: evidence('insufficient', None))
    def forbidden(*args, **kwargs):
        raise AssertionError('Optional endpoint must not pay for global search')
    monkeypatch.setattr(module, 'register', forbidden)
    probe = {}
    assert stitcher.feed(scene[20:160], speculative=True, diagnostic=probe) is Outcome.UNALIGNED
    assert probe['stage'] == 'speculative-evidence-insufficient'
    assert stitcher.frames == count and stitcher.last_diagnostic is diagnostic
    assert stitcher._source_anchors is anchors and stitcher._canvas_sources.records is records
    assert stitcher.last_reference is reference and np.array_equal(before, stitcher.image())


def test_normal_insufficient_and_single_anchor_speculation_keep_full_search(monkeypatch):
    stitcher, scene = prepared()
    calls = []
    monkeypatch.setattr(module, 'estimate_pose', lambda *args: evidence('insufficient', None))
    def reject(*args, diagnostic, **kwargs):
        calls.append(True)
        diagnostic.update(stage='consensus')
        return None
    monkeypatch.setattr(module, 'register', reject)
    assert stitcher.feed(scene[20:160]) is Outcome.UNALIGNED
    assert len(calls) == 1
    stitcher._source_anchors = stitcher._source_anchors[:1]
    assert stitcher.feed(scene[20:160], speculative=True) is Outcome.UNALIGNED
    assert len(calls) == 2


def test_wrong_source_integer_must_fall_back_and_keep_canvas_ambiguity(monkeypatch):
    stitcher, scene = prepared()
    before = stitcher.image().copy()
    calls = []
    monkeypatch.setattr(module, 'estimate_pose', lambda *args: evidence(pose=(0., 21.)))
    def reject(*args, diagnostic, **kwargs):
        calls.append(True)
        diagnostic.update(stage='ambiguous')
        return None
    monkeypatch.setattr(module, 'register', reject)
    assert stitcher.feed(scene[20:160]) is Outcome.UNALIGNED
    assert calls and stitcher.last_diagnostic['stage'] == 'ambiguous'
    assert np.array_equal(before, stitcher.image())
