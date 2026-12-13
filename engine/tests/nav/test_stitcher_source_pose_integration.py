"""End-to-end bounded source-pose recovery without changing native pixels."""
import numpy as np

from gamepilot.nav.stitcher import Outcome, Stitcher

from .source_pose_fixtures import header_animation_frames, repeated_row_frames
from .test_registration_thin_text_sequence import rendered_crop, thin_settings_page


def test_long_rendered_sequence_reaches_end_without_repeated_row_alias():
    page = thin_settings_page()
    stitcher = Stitcher()
    accepted = []
    for index, top in enumerate(range(0, 2001, 17)):
        outcome = stitcher.feed(rendered_crop(page, top, index, 'varying-phase-jpeg'))
        if outcome is Outcome.PLACED:
            x, y = stitcher.frame_rect[:2]
            assert abs(x) <= 1 and abs(y - top) <= 1, (index, top, stitcher.frame_rect)
            accepted.append(index)
        assert len(stitcher._source_anchors) <= 5
    assert accepted[-1] == 117, (accepted, stitcher.last_diagnostic)
    assert len(accepted) >= 100
    assert stitcher.size[1] >= 2558


def test_unrelated_body_cannot_be_rescued_by_fixed_header():
    stitcher = Stitcher()
    for index, (_, _, frame) in enumerate(header_animation_frames(unrelated=True)):
        outcome = stitcher.feed(frame)
        if index:
            assert outcome is Outcome.UNALIGNED
        else:
            assert outcome is Outcome.PLACED
    assert stitcher.placed == 1 and len(stitcher._source_anchors) == 1


def test_repeated_row_ambiguity_cannot_bootstrap_source_anchors():
    stitcher = Stitcher()
    for index, (_, _, frame) in enumerate(repeated_row_frames(unique=False, varying_phase=False)):
        if index > 4:
            break
        outcome = stitcher.feed(frame)
        if index:
            assert outcome is Outcome.UNALIGNED
    assert stitcher.placed == 1 and len(stitcher._source_anchors) == 1


def test_failed_speculation_and_pause_preserve_source_anchors_and_native_pixels():
    page = thin_settings_page()
    stitcher = Stitcher()
    for index, top in enumerate((0, 17, 34)):
        assert stitcher.feed(rendered_crop(page, top, index, 'varying-phase-jpeg')) is Outcome.PLACED
    anchors = stitcher._source_anchors
    records = stitcher._canvas_sources.records
    image = stitcher.image().copy()
    unrelated = np.random.default_rng(519).integers(0, 256, (570, 632, 3), np.uint8)
    assert stitcher.feed(unrelated, speculative=True) is Outcome.UNALIGNED
    assert stitcher._source_anchors is anchors
    assert stitcher._canvas_sources.records is records
    assert np.array_equal(image, stitcher.image())
    stitcher.reset_prediction()
    assert stitcher._source_anchors is anchors
    assert stitcher._canvas_sources.records is records
    assert stitcher.feed(rendered_crop(page, 85, 5, 'varying-phase-jpeg')) is Outcome.PLACED
    assert np.array_equal(image, stitcher.image()[:image.shape[0], :image.shape[1]])
