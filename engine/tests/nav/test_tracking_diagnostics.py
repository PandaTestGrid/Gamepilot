"""Read-only localization evidence never exposes rejected candidate coordinates."""
import json

import numpy as np
import pytest

from gamepilot.nav.tracking import TrackingConfig, track_diagnostic

from .test_tracking import _world


def test_tracking_success_reports_native_geometry_and_peak_evidence():
    world = _world()
    result = track_diagnostic(world, world[60:140, 100:180], TrackingConfig((0, 0, 1, 1)))
    assert result.pose is not None
    data = result.diagnostics
    assert data['mapSize'] == [420, 320]
    assert data['frameSize'] == data['cropSize'] == data['scaledSize'] == [80, 80]
    assert data['maskPixels'] > 64
    assert data['bestScore'] > .99
    assert data['scoreMargin'] == pytest.approx(data['bestScore'] - data['runnerUpScore'])
    assert data['minScore'] == .65 and data['requiredMargin'] == .05
    json.dumps(data, allow_nan=False)


def test_low_texture_retains_dimensions_but_no_guess():
    result = track_diagnostic(_world(), np.full((80, 80, 3), 90, np.uint8), TrackingConfig((0, 0, 1, 1)))
    assert result.pose is None and result.reason == 'low_texture'
    assert result.diagnostics['textureStd'] < 2 / 255
    assert result.diagnostics['scaledSize'] == [80, 80]
    assert 'bestScore' not in result.diagnostics
    assert 'x' not in result.diagnostics and 'y' not in result.diagnostics


def test_unrelated_frame_reports_rejected_peak_scores_without_coordinates():
    result = track_diagnostic(_world(), _world(80, 80, seed=99), TrackingConfig((0, 0, 1, 1)))
    assert result.pose is None and result.reason == 'no_match'
    assert result.diagnostics['bestScore'] < .65
    assert isinstance(result.diagnostics['runnerUpScore'], float)
    assert 'x' not in result.diagnostics and 'y' not in result.diagnostics
    json.dumps(result.diagnostics, allow_nan=False)


def test_result_default_diagnostics_are_not_shared():
    from gamepilot.nav.tracking import TrackingResult
    first, second = TrackingResult(None), TrackingResult(None)
    first.diagnostics['a'] = 1
    assert second.diagnostics == {}
