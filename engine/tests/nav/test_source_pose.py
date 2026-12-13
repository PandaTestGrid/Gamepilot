"""Pure immutable source-pose evidence; not wired to canvas admission yet."""
import cv2
import numpy as np

from gamepilot.nav import source_pose
from gamepilot.nav.source_pose import SourceAnchor, commit_anchor, estimate_pose
from gamepilot.nav.stitcher import Outcome, Stitcher

from .test_registration_thin_text_sequence import rendered_crop, thin_settings_page


def test_anchor_ownership_budget_and_failed_estimate_do_not_mutate():
    original = np.zeros((64, 64), np.uint8)
    anchor = SourceAnchor.capture(0, original, (0., 0.))
    original[:] = 123
    assert not anchor.gray.any() and not anchor.gray.flags.writeable
    anchors = commit_anchor((), anchor).anchors
    assert estimate_pose(anchors, original).status == 'insufficient'
    assert not anchor.gray.any()
    large = SourceAnchor(1, np.zeros((3000, 3000), np.uint8), (0., 0.))
    refusal = commit_anchor(anchors, large)
    assert refusal.status == 'budget' and refusal.anchors is anchors
    invalid = SourceAnchor(2, original, (float('nan'), 0.))
    assert commit_anchor(anchors, invalid).status == 'invalid'


def test_commit_count_total_budget_and_public_constructor_ownership():
    anchors = ()
    pixels = np.zeros((64, 64), np.uint8)
    for index in range(8):
        anchors = commit_anchor(anchors, SourceAnchor(index, pixels, (0., 0.))).anchors
    pixels[:] = 123
    assert len(anchors) == 5 and [a.index for a in anchors] == [3, 4, 5, 6, 7]
    assert not any(a.gray.any() for a in anchors)
    large = np.zeros((2048, 3072), np.uint8)
    first = commit_anchor((), SourceAnchor(0, large, (0., 0.))).anchors
    second = commit_anchor(first, SourceAnchor(1, large, (0., 0.))).anchors
    refusal = commit_anchor(second, SourceAnchor(2, large, (0., 0.)))
    assert refusal.status == 'budget' and refusal.anchors is second
    assert estimate_pose((), np.zeros((3, 4, 3), np.uint8)).status == 'invalid'


def test_multiple_independent_supported_clusters_are_ambiguous(monkeypatch):
    gray = np.random.default_rng(2).integers(0, 255, (96, 96), np.uint8)
    anchors = tuple(SourceAnchor.capture(i, gray, (0., 0.)) for i in range(2))
    monkeypatch.setattr(source_pose, 'feature_translations', lambda *args: [(0, 0), (0, 20)])
    monkeypatch.setattr(cv2, 'phaseCorrelate', lambda *args: ((0., 0.), .99))
    monkeypatch.setattr(source_pose, 'verify_overlap', lambda *args, **kwargs: .99)
    result = estimate_pose(anchors, gray)
    assert result.status == 'ambiguous' and result.pose is None
    assert len(result.hypotheses) == 4
    monkeypatch.setattr(cv2, 'phaseCorrelate', lambda *args: ((0., 1.06), .99))
    assert estimate_pose(anchors, gray).status == 'insufficient'
    monkeypatch.setattr(cv2, 'phaseCorrelate', lambda *args: ((float('nan'), 0.), .99))
    assert estimate_pose(anchors, gray).status == 'insufficient'


def test_safe_source_pose_long_rendered_thin_sequence_reaches_end():
    page = thin_settings_page()
    anchors = ()
    bootstrap = Stitcher()
    accepted = []
    phases = ((0., 0.), (.12, .22), (-.18, -.24), (.2, .35), (-.12, -.33), (.05, .12))
    for index, top in enumerate(range(0, 2001, 17)):
        image = rendered_crop(page, top, index, 'varying-phase-jpeg')
        gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
        result = estimate_pose(anchors, gray)
        if index == 0:
            assert bootstrap.feed(image) is Outcome.PLACED
            pose = (0., 0.)
        elif len(anchors) < 2:
            # Explicit external bootstrap proof, not a one-anchor admission flag.
            outcome = bootstrap.feed(image)
            assert outcome in (Outcome.PLACED, Outcome.UNCHANGED)
            assert len(result.hypotheses) == 1
            pose = result.hypotheses[0].pose
            assert max(abs(pose[k] - bootstrap.frame_rect[k]) for k in (0, 1)) <= .55
        elif result.status == 'unique':
            pose = result.pose
            assert len(result.anchor_ids) >= 2
        else:
            continue
        px, py = phases[index % len(phases)]
        assert max(abs(pose[0] + px), abs(pose[1] - (top - py))) < .5, (index, pose)
        accepted.append((index, pose, result.anchor_ids))
        if len(anchors) < 2 or index % 5 == 0:
            committed = commit_anchor(anchors, SourceAnchor.capture(index, gray, pose))
            assert committed.status == 'committed'
            anchors = committed.anchors
        assert len(anchors) <= 5
    assert accepted[-1][0] == 117 and len(accepted[-1][2]) >= 2
    assert len(accepted) >= 110
