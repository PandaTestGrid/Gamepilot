"""Descriptor reuse is an optimization only: proposal and pose votes stay exact."""
import cv2
import numpy as np
import pytest

from gamepilot.nav import source_pose
from gamepilot.nav.registration_proposals import (
    extract_features,
    feature_translations,
    feature_translations_prepared,
)
from gamepilot.nav.source_pose import SourceAnchor, commit_anchor, estimate_pose

from .test_registration_thin_text_sequence import rendered_crop, thin_settings_page


@pytest.mark.parametrize('shape', [(570, 632), (1400, 320)])
def test_prepared_proposals_equal_public_api_with_partial_coverage(shape):
    old = np.random.default_rng(91).integers(0, 256, shape, np.uint8)
    new = np.roll(old, (7, 11), axis=(0, 1))
    seen = np.ones(shape, bool)
    seen[:70] = False
    assert feature_translations(old, seen, new) == feature_translations_prepared(
        extract_features(old, seen), extract_features(new))


def test_capture_features_owned_and_commit_resnapshots_public_inputs():
    pixels = np.random.default_rng(4).integers(0, 256, (96, 96), np.uint8)
    captured = SourceAnchor.capture(0, pixels, (0., 0.))
    assert not captured._features.points.flags.writeable
    assert not captured._features.descriptors.flags.writeable
    original = captured.gray.copy()
    pixels[:] = 0
    assert np.array_equal(captured.gray, original)
    direct = SourceAnchor(1, pixels, (0., 0.))
    assert direct._features is None
    committed = commit_anchor((), direct).anchors[0]
    pixels[:] = 255
    assert not committed.gray.any()
    assert committed._features is not None
    assert 'features' not in SourceAnchor.__init__.__annotations__


def test_five_anchors_extract_current_once_per_estimate_and_votes_equal(monkeypatch):
    page = thin_settings_page()
    anchors = tuple(SourceAnchor.capture(i, cv2.cvtColor(rendered_crop(
        page, i * 17, i, 'varying-phase-jpeg'), cv2.COLOR_BGR2GRAY), (0., i * 17.)) for i in range(5))
    gray = cv2.cvtColor(rendered_crop(page, 85, 5, 'varying-phase-jpeg'), cv2.COLOR_BGR2GRAY)
    calls = []
    extract = source_pose.extract_features

    def counted(*args, **kwargs):
        calls.append(args[0])
        return extract(*args, **kwargs)

    monkeypatch.setattr(source_pose, 'extract_features', counted)
    cached = estimate_pose(anchors, gray)
    assert len(calls) == 1 and calls[0] is gray
    assert estimate_pose(anchors, gray) == cached
    assert len(calls) == 2
    # Existing proposal override seam also provides an exact uncached reference.
    monkeypatch.setattr(source_pose, 'feature_translations', lambda *args: feature_translations(*args))
    assert estimate_pose(anchors, gray) == cached


def test_direct_mutable_anchor_is_not_cached_across_estimates():
    gray = np.random.default_rng(7).integers(0, 256, (96, 96), np.uint8)
    pixels = gray.copy()
    anchor = SourceAnchor(0, pixels, (0., 0.))
    assert estimate_pose((anchor,), gray).hypotheses
    pixels[:] = 0
    assert not estimate_pose((anchor,), gray).hypotheses
    assert anchor._features is None
