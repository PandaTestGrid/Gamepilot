"""Failure replay evidence is bounded, local, atomic and never a detector error."""
import base64
import json

import cv2
import numpy as np
import pytest

from gamepilot.nav import fixed_arrow_matcher as matcher
from gamepilot.nav import perception_diagnostics as module

from .test_fixed_arrow_matcher import fixture, profile, sample


@pytest.fixture
def evidence(tmp_path, monkeypatch):
    monkeypatch.setattr(module.store, 'map_directory', lambda _map_id: tmp_path)
    monkeypatch.setattr(module, '_LAST_ATTEMPT', module.OrderedDict())
    image, _mask = fixture('arrow')
    data = profile(sample(image))
    data['revision'] = 7
    absent = np.full_like(image, 90)
    _, encoded = cv2.imencode('.png', absent)
    url = 'data:image/png;base64,' + base64.b64encode(encoded).decode()
    observed = matcher.analyze(absent, data)
    observed.pop('_mask')
    result = {**observed, 'image': url, 'filteredImage': url,
              'width': image.shape[1], 'height': image.shape[0], 'profileRevision': 7}
    return tmp_path / module.FILE_NAME, data, result


def test_failure_persists_and_replays_identically(evidence):
    path, data, result = evidence
    module.record_failure('map', data, result)
    saved = json.loads(path.read_text(encoding='utf-8'))
    assert saved['schema_version'] == 1 and saved['createdAt']
    assert saved['profileRevision'] == 7
    assert saved['targetId'] == 'player'
    raw = base64.b64decode(saved['image'].split(',')[1])
    current = cv2.imdecode(np.frombuffer(raw, np.uint8), cv2.IMREAD_COLOR)
    replay = matcher.analyze(current, profile(saved['reference']))
    assert replay['status'] == saved['status']
    assert replay['reason'] == saved['reason']
    assert replay['diagnostics'] == saved['diagnostics']


def test_raw_method_records_original_without_fake_filtered_image(evidence):
    path, data, result = evidence
    result.pop('filteredImage')
    result['method'] = 'raw_template'
    module.record_failure('map', data, result)
    saved = json.loads(path.read_text(encoding='utf-8'))
    assert saved['method'] == 'raw_template'
    assert saved['algorithm_version'] == 'raw-native-appearance-edges-blur-v2'
    assert saved['image'] == result['image']
    assert 'filteredImage' not in saved


def test_legacy_method_still_requires_filtered_pixels(evidence):
    path, data, result = evidence
    result.pop('filteredImage')
    module.record_failure('map', data, result)
    assert not path.exists()


def test_matched_does_not_overwrite_failure(evidence):
    path, data, result = evidence
    module.record_failure('map', data, result)
    before = path.read_bytes()
    module.record_failure('map', data, {**result, 'status': 'matched'})
    assert path.read_bytes() == before


def test_attempts_throttled_and_latest_replaces(evidence, monkeypatch):
    path, data, result = evidence
    clock = [100.]
    monkeypatch.setattr(module.time, 'monotonic', lambda: clock[0])
    module.record_failure('map', data, result)
    before = path.read_bytes()
    clock[0] += 4.9
    module.record_failure('map', data, {**result, 'reason': 'later'})
    assert path.read_bytes() == before
    clock[0] += .2
    module.record_failure('map', data, {**result, 'reason': 'later'})
    assert json.loads(path.read_text())['reason'] == 'later'


def test_bad_io_never_raises(evidence, monkeypatch):
    _path, data, result = evidence
    def failed(*args):
        raise OSError('disk unavailable')
    monkeypatch.setattr(module.store, '_atomic_write', failed)
    module.record_failure('map', data, result)


def test_oversize_skipped_without_write(evidence, monkeypatch):
    path, data, result = evidence
    monkeypatch.setattr(module, 'MAX_PAYLOAD_BYTES', 100)
    module.record_failure('map', data, result)
    assert not path.exists()


@pytest.mark.parametrize('change', ['unconfigured', 'invalid-image'])
def test_missing_configuration_or_images_skipped(evidence, change):
    path, data, result = evidence
    if change == 'unconfigured':
        data['activeTargetId'] = None
    else:
        result['image'] = 'not an encoded image'
    module.record_failure('map', data, result)
    assert not path.exists()


def test_malformed_payload_never_raises(evidence):
    _path, data, result = evidence
    module.record_failure('map', {'targets': None}, result)
    module.record_failure('map', data, {**result, 'diagnostics': {'bad': float('nan')}})


def test_rate_limit_map_tracking_is_bounded(evidence, monkeypatch):
    _path, data, result = evidence
    monkeypatch.setattr(module, 'MAX_TRACKED_MAPS', 3)
    for index in range(5):
        module.record_failure(str(index), data, result)
    assert list(module._LAST_ATTEMPT) == ['2', '3', '4']
