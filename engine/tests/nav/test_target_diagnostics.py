"""Live threshold tuning and candidate evidence stay separate from steering."""
import threading
import time

import cv2
import numpy as np
import pytest

from gamepilot.nav.target_runtime import TargetRun, parse_request

from .test_follow_runtime import Session, wait_for
from .test_target_runtime import params
from .test_target_tracking_scale import _frame, _tracker


@pytest.mark.parametrize('value', [None, True, '0.1', -.01, 1.01, float('nan'), float('inf')])
def test_start_margin_strict(value):
    with pytest.raises(ValueError, match='ambiguityMargin'):
        parse_request(params(ambiguityMargin=value))


def test_candidate_geometry_and_duplicate_scores():
    result = _tracker().match(_frame((10, 10, 1), (190, 110, 1)))
    assert not result['found'] and result['reason'] == 'ambiguous'
    assert not {'x', 'y', 'bbox'} & result.keys()
    assert len(result['candidates']) == 2
    boxes = [candidate['bbox'] for candidate in result['candidates']]
    assert {tuple(round(v, 5) for v in box) for box in boxes} == {
        tuple(round(v, 5) for v in box) for box in
        ([10/384, 10/256, 48/384, 40/256], [190/384, 110/256, 48/384, 40/256])}
    assert result['secondScore'] > .99
    assert result['scoreGap'] == pytest.approx(result['score'] - result['secondScore'])
    assert result['minScore'] == .75 and result['ambiguityMargin'] == .05


@pytest.mark.parametrize('kind', ['found', 'low', 'resolution'])
def test_diagnostics_on_all_results(kind):
    frame = _frame((100, 80, 1))
    if kind == 'low':
        frame[:] = 90
    elif kind == 'resolution':
        frame = frame[:100, :100]
    result = _tracker().match(frame)
    assert {'candidates', 'secondScore', 'scoreGap', 'minScore', 'ambiguityMargin'} <= result.keys()
    if kind == 'resolution':
        assert result['candidates'] == [] and result['scoreGap'] is None
    else:
        assert len(result['candidates']) == 2
        assert all(np.isfinite(c['score']) for c in result['candidates'])
    if not result['found']:
        assert not {'x', 'y', 'bbox'} & result.keys()


def test_nonfinite_maps_never_expose_nonfinite_candidates(monkeypatch):
    monkeypatch.setattr(cv2, 'matchTemplate', lambda *args: np.full((2, 2), np.nan, np.float32))
    result = _tracker().match(_frame((20, 30, 1)))
    assert result['found'] is False
    assert result['candidates'] == []
    assert result['secondScore'] is None


def test_live_configure_atomic_validation_and_snapshot():
    session = Session()
    # A real textured template avoids test-only tracker configuration semantics.
    session._latest_frame.image = _frame((20, 30, 1))
    run = TargetRun(session, 'd', parse_request(params(targetRoi=[20/384, 30/256, 48/384, 40/256])))
    for patch in ({}, {'minScore': True}, {'ambiguityMargin': 2}, {'unknown': .8},
                  {'minScore': .9, 'ambiguityMargin': float('nan')}):
        with pytest.raises(ValueError):
            run.configure({'runId': run.run_id, **patch})
        assert run.tracker.thresholds() == (.75, .05)
    snapshot = run.configure({'runId': run.run_id, 'minScore': .9, 'ambiguityMargin': .2})
    assert snapshot['minScore'] == .9 and snapshot['ambiguityMargin'] == .2
    assert run.tracker.thresholds() == (.9, .2)
    assert run.configure({'ambiguityMargin': 0})['minScore'] == .9
    run.stop()
    with pytest.raises(ValueError, match='结束'):
        run.configure({'minScore': .8})


def test_inflight_match_keeps_atomic_threshold_pair(monkeypatch):
    tracker = _tracker()
    entered, proceed = threading.Event(), threading.Event()
    original = cv2.matchTemplate

    def match(*args):
        entered.set()
        assert proceed.wait(2)
        return original(*args)

    monkeypatch.setattr(cv2, 'matchTemplate', match)
    results = []
    worker = threading.Thread(target=lambda: results.append(tracker.match(_frame((100, 80, 1)))))
    worker.start()
    try:
        assert entered.wait(1)
        tracker.configure(min_score=.9, ambiguity_margin=.2)
    finally:
        proceed.set()
        worker.join(2)
    assert (results[0]['minScore'], results[0]['ambiguityMargin']) == (.75, .05)
    result = tracker.match(_frame((100, 80, 1)))
    assert (result['minScore'], result['ambiguityMargin']) == (.9, .2)


@pytest.mark.parametrize('reason,state', [('low_confidence', 'searching'), ('ambiguous', 'ambiguous')])
def test_continuous_uncertainty_safe_fresh_recovery(reason, state):
    class Tracker:
        calls = 0
        found = False
        def __init__(self, *args, **kwargs):
            pass
        def match(self, image):
            self.calls += 1
            return {'found': self.found, 'reason': reason, 'x': .8, 'y': .3}

    session = Session()
    session.device_id = 'd'
    config = parse_request(params(centerOnly=True, continuousCenter=True,
                                  camera={'roi': [.5, .2, .4, .5]}))
    run = TargetRun(session, 'd', config, tracker_factory=Tracker)
    try:
        run.start()
        wait_for(lambda: run.snapshot()['state'] == state)
        assert run.active
        assert all(event['type'] == 'release' for _, event in session.events)
        observation = run.snapshot()['observation']
        assert observation['frameIndex'] == 1
        assert observation['frameWidth'] == session._latest_frame.image.shape[1]
        assert observation['frameHeight'] == session._latest_frame.image.shape[0]
        assert observation['frameTs'] == session._latest_frame.ts
        time.sleep(.08)
        assert run.tracker.calls == 1
        run.tracker.found = True
        session.push(2)
        wait_for(lambda: run.snapshot()['state'] == 'centering')
        assert run.active and run.snapshot()['error'] is None
        assert run.snapshot()['cameraSteps'] == 1
    finally:
        run.stop()


def test_dynamic_margin_changes_ambiguity_decision(monkeypatch):
    tracker = _tracker(ambiguity_margin=.02)
    tracker._templates = tracker._templates[:1]
    scores = np.zeros((217, 337), np.float32)
    scores[10, 10], scores[110, 190] = .9, .86
    monkeypatch.setattr(cv2, 'matchTemplate', lambda *args: scores.copy())
    assert tracker.match(_frame((10, 10, 1)))['found'] is True
    tracker.configure(min_score=.75, ambiguity_margin=.05)
    result = tracker.match(_frame((10, 10, 1)))
    assert result['reason'] == 'ambiguous' and result['found'] is False
    assert result['ambiguityMargin'] == .05


def test_dynamic_threshold_changes_match_decision():
    tracker = _tracker()
    frame = _frame((100, 80, 1))
    noise = np.random.default_rng(44).integers(-4, 5, (40, 48))
    frame[80:120, 100:148] = np.clip(frame[80:120, 100:148].astype(int) + noise, 0, 255)
    tracker.configure(min_score=1, ambiguity_margin=.05)
    assert tracker.match(frame)['reason'] == 'low_confidence'
    tracker.configure(min_score=.75, ambiguity_margin=.05)
    assert tracker.match(frame)['found'] is True
