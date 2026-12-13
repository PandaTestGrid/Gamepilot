"""Rejected keyframe probes must not count as failed real capture frames."""
import numpy as np

from gamepilot.nav.stitcher import ERROR_UNALIGNED, Outcome, Stitcher


def state(stitcher):
    return (stitcher.frames, stitcher.placed, stitcher._failures, stitcher.error,
            stitcher._velocity, stitcher.frame_rect, stitcher.full,
            stitcher.last_diagnostic, stitcher.last_reference)


def test_failed_probes_preserve_all_committed_state_and_do_not_lock_out():
    scene = np.random.default_rng(52).integers(0, 256, (160, 160, 3), np.uint8)
    stitcher = Stitcher()
    stitcher.feed(scene[:100])
    stitcher.feed(scene[10:110])
    before = state(stitcher)
    image = stitcher.image().copy()
    unrelated = np.random.default_rng(912).integers(0, 256, (100, 160, 3), np.uint8)
    for _ in range(12):
        evidence = {}
        assert stitcher.feed(unrelated, speculative=True, diagnostic=evidence) is Outcome.UNALIGNED
        assert evidence['stage'] != 'placed'
        assert state(stitcher) == before
        assert np.array_equal(stitcher.image(), image)
    assert stitcher.error is None
    assert stitcher.feed(scene[20:120]) is Outcome.PLACED
    assert stitcher.frame_rect == (0, 20, 160, 100)


def test_successful_keyframe_commits_once_without_copying_canvas(monkeypatch):
    scene = np.random.default_rng(8).integers(0, 256, (180, 160, 3), np.uint8)
    stitcher = Stitcher()
    stitcher.feed(scene[:100])
    monkeypatch.setattr(stitcher._canvas, 'image', lambda: (_ for _ in ()).throw(AssertionError('no canvas snapshots')))
    assert stitcher.feed(scene[60:160], speculative=True) is Outcome.PLACED
    assert stitcher.frames == stitcher.placed == 2
    assert stitcher.frame_rect == (0, 60, 160, 100)
    assert stitcher.feed(scene[60:160], speculative=True) is Outcome.UNCHANGED
    assert stitcher.frames == 3 and stitcher.placed == 2


def test_cancel_and_waiting_speculation_restore_prior_error_and_prediction():
    scene = np.random.default_rng(9).integers(0, 256, (120, 160, 3), np.uint8)
    stitcher = Stitcher()
    stitcher.feed(scene[:100])
    stitcher.feed(scene[10:110])
    stitcher.error = ERROR_UNALIGNED
    stitcher._failures = 9
    before = state(stitcher)
    assert stitcher.feed(scene[20:120], speculative=True, cancelled=lambda: True) is Outcome.SKIPPED
    assert state(stitcher) == before
    assert stitcher.feed(np.full((100, 160, 3), 255, np.uint8), speculative=True) is Outcome.WAITING
    assert state(stitcher) == before


def test_skipped_speculative_size_does_not_count_frame():
    image = np.random.default_rng(10).integers(0, 256, (100, 160, 3), np.uint8)
    stitcher = Stitcher()
    stitcher.feed(image)
    before = state(stitcher)
    assert stitcher.feed(image[:80], speculative=True) is Outcome.SKIPPED
    assert state(stitcher) == before
