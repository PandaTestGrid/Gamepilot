"""Status remains responsive while the single consumer registers or encodes a frame."""
import threading
from concurrent.futures import ThreadPoolExecutor

import numpy as np
import pytest

from gamepilot.nav import scan

from .test_scan import FakeDeviceSession, world_texture


@pytest.mark.parametrize("stage", ["feed", "encode"])
def test_snapshot_returns_old_immutable_preview_while_consumer_blocked(monkeypatch, stage):
    source = FakeDeviceSession()
    world = world_texture(160, 100)
    source.push(world[:, :100])
    session = scan.ScanSession(source, (0, 0, 1, 1))
    assert session._consume_once()
    before = session.snapshot()
    entered, release = threading.Event(), threading.Event()
    if stage == "feed":
        original = session._stitcher.feed
        def blocked(image, **kwargs):
            entered.set()
            assert release.wait(2)
            return original(image, **kwargs)
        monkeypatch.setattr(session._stitcher, "feed", blocked)
    else:
        original = scan.store.preview_data_url
        def blocked_encode(*args, **kwargs):
            entered.set()
            assert release.wait(2)
            return original(*args, **kwargs)
        monkeypatch.setattr(scan.store, "preview_data_url", blocked_encode)
    source.push(world[:, 20:120])
    with ThreadPoolExecutor(max_workers=2) as pool:
        consuming = pool.submit(session._consume_once)
        try:
            assert entered.wait(1)
            snapshot = pool.submit(session.snapshot).result(timeout=.3)
            assert snapshot["preview"] == before["preview"]
            assert snapshot["placed"] == 1 and snapshot["width"] == 100
            snapshot["placed"] = 999
            assert session.snapshot()["placed"] == 1
        finally:
            release.set()
        assert consuming.result(timeout=2)
    after = session.snapshot()
    assert after["placed"] == 2 and after["width"] == 120
    assert after["preview"] != before["preview"]
    assert np.array_equal(session.stop(), session._stitcher.image())


def test_pause_acknowledges_without_waiting_for_feed_and_invalidates_it(monkeypatch):
    source = FakeDeviceSession()
    world = world_texture(160, 100)
    source.push(world[:, :100])
    session = scan.ScanSession(source, (0, 0, 1, 1))
    session._consume_once()
    entered, release, pause_started = threading.Event(), threading.Event(), threading.Event()
    original = session._stitcher.feed
    def blocked(image, **kwargs):
        entered.set()
        assert release.wait(2)
        return original(image, **kwargs)
    monkeypatch.setattr(session._stitcher, "feed", blocked)
    source.push(world[:, 20:120])
    with ThreadPoolExecutor(max_workers=3) as pool:
        consuming = pool.submit(session._consume_once)
        def pause():
            pause_started.set()
            return session.set_paused(True)
        try:
            assert entered.wait(1)
            pausing = pool.submit(pause)
            assert pause_started.wait(1)
            assert pausing.result(timeout=.2)["paused"]
            assert pool.submit(session.snapshot).result(timeout=.3)["placed"] == 1
        finally:
            release.set()
        assert not consuming.result(timeout=2)
        assert pausing.result(timeout=2)["paused"]
    source.push(world[:, 40:140])
    assert not session._consume_once()
    assert session.snapshot()["placed"] == 1
    assert session.stop() is not None
