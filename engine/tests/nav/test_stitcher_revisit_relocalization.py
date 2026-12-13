"""Known-region relocalization distinguishes missing adjacency from conflict."""
import cv2
import numpy as np

from gamepilot.nav import stitcher as module
from gamepilot.nav.registration import Alignment, register, to_gray
from gamepilot.nav.stitcher import Outcome, Stitcher


def prepared():
    scene = np.random.default_rng(753).integers(0, 256, (220, 1100, 3), np.uint8)
    scene = cv2.GaussianBlur(scene, (3, 3), .6)
    target = Stitcher()
    target.seed(scene, np.ones(scene.shape[:2], bool))
    assert target.feed(scene[:, 800:1060]) is Outcome.PLACED
    assert target.frame_rect == (800, 0, 260, 220)
    assert not target._source_anchors
    return target, scene


def test_verified_global_revisit_without_adjacent_overlap_recovers():
    target, scene = prepared()
    frame = scene[:, 40:300]
    # Prove that global registration itself already finds the old region.
    candidate = register(target._canvas, to_gray(frame), (800, 0))
    assert candidate is not None and (candidate.x, candidate.y) == (40, 0)
    before = target.image().copy()
    assert target.feed(frame) is Outcome.PLACED
    assert target.frame_rect == (40, 0, 260, 220)
    assert target.last_diagnostic['canvas_relocalization']
    np.testing.assert_array_equal(target.image(), before)


def test_nonadjacent_proposal_cannot_bypass_native_canvas_verification(monkeypatch):
    target, _scene = prepared()
    before = target.image().copy()
    reference = target.last_reference
    monkeypatch.setattr(module, 'register', lambda *args, **kwargs: Alignment(40, 0, 1., 1.))
    unrelated = np.random.default_rng(754).integers(0, 256, (220, 260, 3), np.uint8)
    assert target.feed(unrelated) is Outcome.UNALIGNED
    assert target.last_reference is reference
    np.testing.assert_array_equal(target.image(), before)


def test_nonadjacent_partial_coverage_cannot_extend_from_relocalization(monkeypatch):
    target, scene = prepared()
    monkeypatch.setattr(module, 'register', lambda *args, **kwargs: Alignment(-20, 0, 1., .9))
    frame = np.zeros((220, 260, 3), np.uint8)
    frame[:, 20:] = scene[:, :240]
    before = target.image().copy()
    assert target.feed(frame) is Outcome.UNALIGNED
    np.testing.assert_array_equal(target.image(), before)


def test_actual_adjacent_conflict_remains_a_veto(monkeypatch):
    target, scene = prepared()
    # Simulate a stale/different last capture: the canvas still matches exactly,
    # but overlapping accepted source evidence contradicts that candidate.
    target._last_gray = np.random.default_rng(755).integers(0, 256, (220, 260), np.uint8)
    monkeypatch.setattr(module, 'exact_native_position', lambda *args: None)
    monkeypatch.setattr(module, 'static_alignment', lambda *args, **kwargs: False)
    monkeypatch.setattr(module, 'register', lambda *args, **kwargs: Alignment(760, 0, 1., 1.))
    before = target.image().copy()
    assert target.feed(scene[:, 760:1020]) is Outcome.UNALIGNED
    assert not target.last_diagnostic.get('canvas_relocalization')
    np.testing.assert_array_equal(target.image(), before)
