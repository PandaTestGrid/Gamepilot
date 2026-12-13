"""Sparse-overlap proposals are shared, but native pixels and anchors never are."""
import json
import os
from pathlib import Path

import cv2
import numpy as np
import pytest

from gamepilot.nav import source_pose
from gamepilot.nav.source_pose import SourceAnchor, estimate_pose


def sparse_page():
    page = np.full((1000, 400), 235, np.uint8)
    rng = np.random.default_rng(41)
    for y in range(20, 980, 47):
        cv2.putText(page, str(rng.integers(100000, 999999)), (30, y),
                    cv2.FONT_HERSHEY_SIMPLEX, .65, 45, 1, cv2.LINE_AA)
    return page


def test_missing_feature_proposal_is_independently_verified(monkeypatch):
    page = sparse_page()
    anchors = (SourceAnchor.capture(0, page[:550], (0., 0.)),
               SourceAnchor.capture(1, page[90:640], (0., 90.)))
    monkeypatch.setattr(source_pose, 'feature_translations',
                        lambda old, *args: [] if np.array_equal(old, anchors[0].gray) else [(0, 269)])
    result = estimate_pose(anchors, page[359:909])
    assert result.status == 'unique'
    assert result.anchor_ids == (0, 1)
    assert np.max(np.abs(np.asarray(result.pose) - (0, 359))) < .1
    # Proposal transfer alone is not an independent vote.
    bad = SourceAnchor.capture(0, np.random.default_rng(9).integers(0, 255, (550, 400), np.uint8), (0., 0.))
    assert estimate_pose((bad, anchors[1]), page[359:909]).status == 'insufficient'
    assert estimate_pose((anchors[1],), page[359:909]).status == 'insufficient'


def test_transferred_alternatives_still_reject_ambiguity(monkeypatch):
    gray = np.random.default_rng(7).integers(0, 255, (200, 200), np.uint8)
    anchors = tuple(SourceAnchor.capture(i, gray, (0., 0.)) for i in range(2))
    calls = iter([[], [(0, 0), (0, 50)]])
    monkeypatch.setattr(source_pose, 'feature_translations', lambda *args: next(calls))
    monkeypatch.setattr(source_pose, 'phase_correlate', lambda *args: ((0., 0.), .99))
    monkeypatch.setattr(source_pose, 'verify_overlap', lambda *args, **kwargs: .99)
    result = estimate_pose(anchors, gray)
    assert result.status == 'ambiguous' and result.pose is None
    assert len(result.hypotheses) == 4


def test_band_proof_cannot_override_whole_phase_rejection(monkeypatch):
    gray = sparse_page()[:550]
    anchors = tuple(SourceAnchor.capture(i, gray, (0., 0.)) for i in range(2))
    monkeypatch.setattr(source_pose, 'feature_translations', lambda *args: [(0, 0)])
    monkeypatch.setattr(source_pose, 'phase_correlate', lambda *args: ((0., 0.), .2))
    # Even matching native bands must not rescue a rejected whole measurement;
    # repeated spatial content can supply an independently agreeing wrong alias.
    assert estimate_pose(anchors, gray).status == 'insufficient'


def test_news_repeated_rows_do_not_gain_band_aliases():
    from .test_stitch_quality import news_page

    page = cv2.cvtColor(news_page(), cv2.COLOR_BGR2GRAY)
    anchors = tuple(SourceAnchor.capture(i, page[top:top + 500], (0., float(top)))
                    for i, top in enumerate((0, 83, 166, 249)))
    result = estimate_pose(anchors, page[332:832])
    assert result.status == 'unique' and result.anchor_ids == (0, 1, 2, 3)
    assert np.max(np.abs(np.asarray(result.pose) - (0, 332))) < .01


@pytest.mark.parametrize('name', ['70a3453c8ac74dcca84a2dc0f32703a2', 'fef9133cc94149678f088901a259903a'])
def test_private_small_overlap_evidence(name):
    root = os.environ.get('GAMEPILOT_REAL_REGISTRATION_FIXTURES')
    if not root:
        pytest.skip('Set GAMEPILOT_REAL_REGISTRATION_FIXTURES to private diagnostics root')
    directory = Path(root) / name
    records = json.loads((directory / 'trace.json').read_text(encoding='utf-8'))['frames']
    frames = [cv2.imdecode(np.fromfile(directory / record['file'], np.uint8), cv2.IMREAD_GRAYSCALE)
              for record in records]
    if name.startswith('70a'):
        first = SourceAnchor.capture(0, frames[0], (0., 0.))
        bootstrap = estimate_pose((first,), frames[2])
        assert len(bootstrap.hypotheses) == 1
        second = SourceAnchor.capture(2, frames[2], bootstrap.hypotheses[0].pose)
        result = estimate_pose((first, second), frames[3])
        assert result.status == 'unique' and result.anchor_ids == (0, 2)
        assert abs(result.pose[0]) < .1 and abs(result.pose[1] - 358.7) < .15
    else:
        # This sparse-text recording has locally plausible ORB shifts but no
        # independently verified full-overlap support. It must remain rejected.
        anchors = tuple(SourceAnchor.capture(i, frames[i], (0., 0.)) for i in (0, 2))
        assert estimate_pose(anchors, frames[-1]).status == 'insufficient'
