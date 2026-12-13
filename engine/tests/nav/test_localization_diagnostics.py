"""Probe replay is cropped, bounded, atomic and best effort; no device input."""
import base64
import json
from types import SimpleNamespace
from unittest.mock import Mock

import cv2
import numpy as np
import pytest

from gamepilot.nav import localization_diagnostics as module
from gamepilot.nav.tracking import TrackingConfig, track_diagnostic

from .test_tracking import _world


@pytest.fixture
def evidence(tmp_path, monkeypatch):
    world = _world()
    cv2.imwrite(str(tmp_path / module.store.IMAGE_NAME), world)
    monkeypatch.setattr(module.store, 'map_directory', lambda _: tmp_path)
    monkeypatch.setattr(module, '_LAST_ATTEMPT', module.OrderedDict())
    frame = np.zeros((160, 160, 3), np.uint8)
    frame[40:120, 40:120] = world[60:140, 100:180]
    config = TrackingConfig((.25, .25, .5, .5))
    source = SimpleNamespace(image=frame, ts=100., index=5)
    found = track_diagnostic(world, frame, config)
    result = {'found': True, 'x': found.pose.x, 'y': found.pose.y, 'score': found.pose.score,
              'diagnostics': found.diagnostics, 'frameTs': 100., 'frameAgeMs': 5.}
    return tmp_path / module.FILE_NAME, world, config, source, result


def test_same_native_crop_replays_same_pose_with_map_stamp(evidence):
    path, world, config, frame, result = evidence
    module.record_probe('map', config, frame, world, result)
    saved = json.loads(path.read_text(encoding='utf-8'))
    crop = cv2.imdecode(np.frombuffer(base64.b64decode(saved['cropImage'].split(',')[1]), np.uint8), 1)
    assert crop.shape == (80, 80, 3)
    assert saved['cropRect'] == [40, 40, 80, 80]
    assert saved['frameIndex'] == 5 and saved['frameSize'] == [160, 160]
    assert saved['originalTracking']['roi'] == [.25, .25, .5, .5]
    assert saved['replayTracking']['roi'] == [0, 0, 1, 1]
    replay = track_diagnostic(world, crop, TrackingConfig.from_dict(saved['replayTracking']))
    assert replay.pose.x == result['x'] and replay.pose.y == result['y']
    assert replay.pose.score == pytest.approx(result['score'])
    stamp = (path.parent / 'map.png').stat()
    assert saved['mapSource']['mtimeNs'] == stamp.st_mtime_ns
    assert saved['mapSource']['sizeBytes'] == stamp.st_size
    assert 'image' not in saved and 'frameImage' not in saved


def test_failure_records_reason_but_never_rejected_coordinates(evidence):
    path, world, config, frame, result = evidence
    result.update(found=False, reason='ambiguous')
    module.record_probe('map', config, frame, world, result)
    saved = json.loads(path.read_text(encoding='utf-8'))
    assert saved['result']['reason'] == 'ambiguous'
    assert not {'x', 'y', 'score'} & saved['result'].keys()


def test_rate_limit_precedes_png_encoding_and_latest_replaces(evidence, monkeypatch):
    path, world, config, frame, result = evidence
    clock = [100.]
    monkeypatch.setattr(module.time, 'monotonic', lambda: clock[0])
    module.record_probe('map', config, frame, world, result)
    before = path.read_bytes()
    encoder = Mock(wraps=cv2.imencode)
    monkeypatch.setattr(module.cv2, 'imencode', encoder)
    clock[0] = 102.
    module.record_probe('map', config, frame, world, result)
    encoder.assert_not_called()
    assert path.read_bytes() == before
    clock[0] = 106.
    frame.index = 6
    module.record_probe('map', config, frame, world, result)
    assert json.loads(path.read_text())['frameIndex'] == 6


def test_io_failure_never_escapes_or_logs_user_payload(evidence, monkeypatch, caplog):
    _path, world, config, frame, result = evidence
    monkeypatch.setattr(module.store, '_atomic_write', Mock(side_effect=OSError('secret payload')))
    module.record_probe('private-map-id', config, frame, world, result)
    assert 'secret payload' not in caplog.text and 'private-map-id' not in caplog.text


def test_crop_and_payload_budgets_skip_oversized_evidence(evidence, monkeypatch):
    path, world, config, frame, result = evidence
    monkeypatch.setattr(module, 'MAX_CROP_PIXELS', 79 * 80)
    module.record_probe('map', config, frame, world, result)
    assert not path.exists()
    monkeypatch.setattr(module, 'MAX_CROP_PIXELS', 1_048_576)
    monkeypatch.setattr(module, 'MAX_BYTES', 100)
    module.record_probe('map', config, frame, world, result)
    assert not path.exists()


def test_map_lru_memory_is_bounded(evidence, monkeypatch):
    _path, world, config, frame, result = evidence
    monkeypatch.setattr(module, 'MAX_MAPS', 2)
    for name in ('a', 'b', 'c'):
        module.record_probe(name, config, frame, world, result)
    assert list(module._LAST_ATTEMPT) == ['b', 'c']
