"""Reference support remains two distinct independently verified observations."""
import cv2
import numpy as np

from gamepilot.nav import source_reference_pose as recovery
from gamepilot.nav.source_pose import PoseEstimate, PoseHypothesis, SourceAnchor, estimate_pose

from .test_registration_thin_text_sequence import rendered_crop, thin_settings_page


def setup_evidence():
    gray = np.random.default_rng(8).integers(0, 255, (96, 96), np.uint8)
    anchor = SourceAnchor.capture(10, gray, (0., 0.))
    evidence = PoseEstimate('insufficient', None, (), (PoseHypothesis(10, (0., 0.), .99, .99),))
    return gray, anchor, evidence


def test_distinct_reference_independently_confirms_without_capturing_features(monkeypatch):
    gray, anchor, evidence = setup_evidence()
    result = recovery.confirm_reference_pose((anchor,), gray.copy(), (0., 0.), 11, gray, evidence)
    assert result.status == 'unique' and result.anchor_ids == (10, 11)
    assert np.max(np.abs(result.pose)) < .01
    assert recovery.confirm_reference_pose((anchor,), np.zeros_like(gray), (0., 0.), 11, gray, evidence) is evidence


def test_missing_continuous_pose_duplicate_identity_and_ambiguity_are_not_rescued(monkeypatch):
    gray, anchor, evidence = setup_evidence()

    def forbidden(*args):
        raise AssertionError('guard must reject before estimation')

    monkeypatch.setattr(recovery, 'estimate_pose', forbidden)
    for last_gray, pose, index in [(gray, None, 11), (gray, (0., 0.), 10),
                                   (anchor.gray, (0., 0.), 11), (gray, (float('nan'), 0.), 11)]:
        assert recovery.confirm_reference_pose((anchor,), last_gray, pose, index, gray, evidence) is evidence
    ambiguous = PoseEstimate('ambiguous', None, (), evidence.hypotheses)
    assert recovery.confirm_reference_pose((anchor,), gray.copy(), (0., 0.), 11, gray, ambiguous) is ambiguous


def test_pair_ambiguity_remains_a_veto_and_only_matching_anchor_is_rechecked(monkeypatch):
    gray, anchor, evidence = setup_evidence()
    extra = SourceAnchor.capture(9, gray, (0., -20.))
    ambiguous = PoseEstimate('ambiguous', None, (), evidence.hypotheses)

    def verify(pair, current):
        assert tuple(a.index for a in pair) == (10, 11)
        assert pair[1]._features is None
        assert current is gray
        return ambiguous

    monkeypatch.setattr(recovery, 'estimate_pose', verify)
    assert recovery.confirm_reference_pose((extra, anchor), gray.copy(), (0., 0.), 11, gray, evidence) is ambiguous


def test_rendered_final_frame_uses_continuous_reference_without_cluster_relaxation():
    page = thin_settings_page()
    last = cv2.cvtColor(rendered_crop(page, 1972, 116, 'varying-phase-jpeg'), cv2.COLOR_BGR2GRAY)
    current = cv2.cvtColor(rendered_crop(page, 1989, 117, 'varying-phase-jpeg'), cv2.COLOR_BGR2GRAY)
    # Known fixture render phase: index116=(-.18,-.24), index117=(.2,.35).
    # The continuous coordinate is top minus phase, never rounded canvas1972.
    anchor_gray = cv2.cvtColor(rendered_crop(page, 1819, 107, 'varying-phase-jpeg'), cv2.COLOR_BGR2GRAY)
    anchor = SourceAnchor.capture(107, anchor_gray, (-.05, 1818.88))
    evidence = estimate_pose((anchor,), current)
    assert evidence.status == 'insufficient' and len(evidence.hypotheses) == 1
    result = recovery.confirm_reference_pose((anchor,), last, (.18, 1972.24), 116, current, evidence)
    assert result.status == 'unique' and result.anchor_ids == (107, 116)
    assert abs(result.pose[1] - 1988.65) < .15
