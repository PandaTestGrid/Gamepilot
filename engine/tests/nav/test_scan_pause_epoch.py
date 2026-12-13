"""Pause/resume invalidates in-flight work without waiting or rolling back canvas."""
import threading
from concurrent.futures import ThreadPoolExecutor

import numpy as np
import pytest

from gamepilot.core.frame import Frame
from gamepilot.nav import scan
from gamepilot.sessions.frame_subscribers import FrameSubscribers


def seeded():
    world = np.random.default_rng(188).integers(0, 256, (100, 180, 3), np.uint8)
    class Source:
        def __init__(self):
            self.frame_subscribers = FrameSubscribers()
            self._latest_frame = Frame(world[:, :100].copy(), (100, 100), index=0)
            self._stop = threading.Event()
            self.capture_error = None
        def push(self, index, x):
            self._latest_frame = Frame(world[:, x:x + 100].copy(), (100, 100), index=index)
            self.frame_subscribers.publish(self._latest_frame)
    source = Source()
    session = scan.ScanSession(source, (0, 0, 1, 1))
    session._subscribe_frames()
    assert session._consume_once()
    return session, source, world


def assert_frozen(session, before, image, cache):
    snapshot = session.snapshot()
    for key in ('placed', 'frames', 'width', 'height', 'preview', 'frameRect'):
        assert snapshot[key] == before[key]
    assert np.array_equal(session._published_image, image)
    assert session._preview_cache is cache


def test_fast_pause_resume_invalidates_blocked_native_feed_and_deferred_prediction(monkeypatch):
    session, source, _ = seeded()
    before = session.snapshot()
    image, cache = session._published_image.copy(), session._preview_cache
    entered, release = threading.Event(), threading.Event()
    original = session._stitcher.feed
    cancellation = []

    def blocked(crop, **kwargs):
        entered.set()
        assert release.wait(3)
        cancellation.append(kwargs['cancelled']())
        return original(crop, **kwargs)

    monkeypatch.setattr(session._stitcher, 'feed', blocked)
    source.push(1, 20)
    with ThreadPoolExecutor(max_workers=3) as pool:
        consuming = pool.submit(session._consume_once)
        try:
            assert entered.wait(1)
            assert pool.submit(session.set_paused, True).result(timeout=.3)['paused']
            assert pool.submit(session.set_paused, False).result(timeout=.3)['paused'] is False
            assert_frozen(session, before, image, cache)
        finally:
            release.set()
        consuming.result(timeout=2)
    assert cancellation == [True]
    assert_frozen(session, before, image, cache)
    monkeypatch.setattr(session._stitcher, 'feed', original)
    source.push(2, 40)
    assert session._consume_once()
    assert session.snapshot()['frameRect']['x'] == 40
    session.cancel()


@pytest.mark.parametrize('resume_before_encode_finishes', [False, True])
def test_old_encode_epoch_cannot_publish_or_cache_even_after_fast_resume(monkeypatch, resume_before_encode_finishes):
    session, source, world = seeded()
    before = session.snapshot()
    image, cache = session._published_image.copy(), session._preview_cache
    entered, release = threading.Event(), threading.Event()
    original = scan.store.preview_data_url
    def blocked(*args, **kwargs):
        entered.set()
        assert release.wait(3)
        return original(*args, **kwargs)
    monkeypatch.setattr(scan.store, 'preview_data_url', blocked)
    source.push(1, 20)
    with ThreadPoolExecutor(max_workers=3) as pool:
        consuming = pool.submit(session._consume_once)
        try:
            assert entered.wait(1)
            # Placement preceding pause is legal; only publication is frozen.
            assert session._stitcher.placed == 2
            assert pool.submit(session.set_paused, True).result(timeout=.3)['paused']
            if resume_before_encode_finishes:
                assert not pool.submit(session.set_paused, False).result(timeout=.3)['paused']
        finally:
            release.set()
        consuming.result(timeout=2)
    assert_frozen(session, before, image, cache)
    if not resume_before_encode_finishes:
        session.set_paused(False)
    monkeypatch.setattr(scan.store, 'preview_data_url', original)
    source.push(2, 40)
    assert session._consume_once()
    assert session.snapshot()['placed'] == 3
    assert np.array_equal(session.stop(), world[:, :140])


def test_stop_after_pause_cannot_be_overwritten_by_stale_encode(monkeypatch):
    session, source, _ = seeded()
    before = session.snapshot()
    image, cache = session._published_image.copy(), session._preview_cache
    entered, release = threading.Event(), threading.Event()
    original = scan.store.preview_data_url
    def blocked(*args, **kwargs):
        entered.set()
        assert release.wait(3)
        return original(*args, **kwargs)
    monkeypatch.setattr(scan.store, 'preview_data_url', blocked)
    source.push(1, 20)
    with ThreadPoolExecutor(max_workers=3) as pool:
        consuming = pool.submit(session._consume_once)
        try:
            assert entered.wait(1)
            pool.submit(session.set_paused, True).result(timeout=.3)
            saved = pool.submit(session.stop).result(timeout=.3)
            assert np.array_equal(saved, image)
            assert not source.frame_subscribers._callbacks
        finally:
            release.set()
        consuming.result(timeout=2)
    assert_frozen(session, before, image, cache)
    assert session.snapshot()['active'] is False
