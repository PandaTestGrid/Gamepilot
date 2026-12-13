"""Exclusions operate on placements, and live changes invalidate old decisions."""
import threading

import cv2
import numpy as np
import pytest

from gamepilot.nav.target_masks import mask_placements
from gamepilot.nav.target_runtime import TargetRun, parse_request

from .test_follow_runtime import Session, wait_for
from .test_target_runtime import params
from .test_target_tracking_scale import _frame, _tracker


@pytest.mark.parametrize('scale', [.85, 1, 1.15])
def test_masked_duplicate_resolves_ambiguity_without_mutating_pixels(scale):
    regions = [[0, 0, .3, .3]]
    tracker = _tracker(exclude_regions=regions)
    frame = _frame((10, 10, scale), (190, 110, scale))
    original, template = frame.copy(), tracker._template.copy()
    result = tracker.match(frame)
    assert result['found'] is True
    assert result['x'] > .4
    assert result['excludeRegions'] == regions
    assert all(c['bbox'][0] >= .3 or c['bbox'][1] >= .3 for c in result['candidates'])
    assert np.array_equal(original, frame)
    assert np.array_equal(template, tracker._template)


def test_partial_overlap_masks_placement_but_touching_edges_do_not():
    scores = np.ones((8, 8), dtype=np.float32)
    mask_placements(scores, 2, 2, (10, 10), ((.3, .3, .1, .1),))
    assert np.isneginf(scores[2, 2])  # only a one-pixel intersection
    assert scores[1, 1] == 1  # right/bottom edges merely touch
    assert scores[4, 4] == 1


def test_full_mask_no_candidates_or_found():
    result = _tracker(exclude_regions=[[0, 0, 1, 1]]).match(_frame((100, 80, 1)))
    assert result['found'] is False and result['reason'] == 'masked'
    assert result['candidates'] == []
    assert result['secondScore'] is None
    assert not {'x', 'y', 'bbox'} & result.keys()


@pytest.mark.parametrize('invalid', [None, True, (), {}, [[True, 0, .1, .1]],
    [[0, 0, 0, 1]], [[.9, 0, .2, 1]], [[0, 0, 1, float('nan')]],
    [[0, 0, 1, float('inf')]], [[0, 0, 1, 1]] * 33, [(0, 0, 1, 1)]])
def test_masks_strict_start_and_atomic_configure(invalid):
    with pytest.raises(ValueError, match='excludeRegions'):
        parse_request(params(excludeRegions=invalid))
    session = Session()
    session._latest_frame.image = _frame((20, 30, 1))
    run = TargetRun(session, 'd', parse_request(params(targetRoi=[20/384, 30/256, 48/384, 40/256])))
    try:
        with pytest.raises(ValueError, match='excludeRegions'):
            run.configure({'minScore': .9, 'ambiguityMargin': .2, 'excludeRegions': invalid})
        assert run.tracker.thresholds() == (.75, .05)
        assert run.snapshot()['excludeRegions'] == []
        snapshot = run.configure({'excludeRegions': [[0, 0, 1, 1]]})
        assert snapshot['minScore'] == .75
        assert snapshot['excludeRegions'] == [[0, 0, 1, 1]]
    finally:
        run.stop()


def test_match_uses_one_immutable_settings_snapshot(monkeypatch):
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
        tracker.configure(min_score=.9, ambiguity_margin=.2, exclude_regions=[[0, 0, 1, 1]])
    finally:
        proceed.set()
        worker.join(2)
    assert results[0]['found']
    assert results[0]['excludeRegions'] == []
    assert results[0]['minScore'] == .75
    assert tracker.match(_frame((100, 80, 1)))['reason'] == 'masked'


def test_live_mask_discards_inflight_found_and_continuous_mask_stays_readonly():
    entered, proceed = threading.Event(), threading.Event()

    class Tracker:
        def __init__(self, *args, **kwargs):
            self.masked = False
            self.calls = 0

        def configure(self, **kwargs):
            self.masked = bool(kwargs['exclude_regions'])

        def match(self, image):
            self.calls += 1
            masked = self.masked
            if self.calls == 1:
                entered.set()
                assert proceed.wait(2)
            return {'found': not masked, 'reason': 'masked' if masked else None, 'x': .8, 'y': .3}

    session = Session()
    session.device_id = 'd'
    config = parse_request(params(centerOnly=True, continuousCenter=True,
                                  camera={'roi': [.5, .2, .4, .5]}))
    run = TargetRun(session, 'd', config, tracker_factory=Tracker)
    try:
        run.start()
        assert entered.wait(1)
        run.configure({'excludeRegions': [[0, 0, 1, 1]]})
        proceed.set()
        session.push(2)
        wait_for(lambda: run.snapshot()['state'] == 'searching')
        assert run.active and run.snapshot()['cameraSteps'] == 0
        assert run.snapshot()['observation']['excludeRegions'] == [[0, 0, 1, 1]]
        assert all(event['type'] == 'release' for _, event in session.events)
        run.configure({'excludeRegions': []})
        session.push(3)
        wait_for(lambda: run.snapshot()['cameraSteps'] == 1)
    finally:
        proceed.set()
        run.stop()
