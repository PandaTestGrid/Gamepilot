"""Native 30fps capture must survive a slower sequential stitching consumer."""
from __future__ import annotations

import threading
import time
from types import SimpleNamespace

import numpy as np

from gamepilot.core.frame import Frame
from gamepilot.nav.scan import ScanSession
from gamepilot.nav.stitcher import Outcome, Stitcher
from gamepilot.sessions.frame_subscribers import FrameSubscribers


def motion_frames():
    # A 3-frame latest-only jump is 45px: only 3/48 rows remain, below 25%.
    # Adjacent 15px motion retains 33/48 rows and is exactly observable.
    scene = np.random.default_rng(314).integers(0, 256, (213, 160, 3), np.uint8)
    frames = []
    for index in range(12):
        native = np.full((80, 200, 3), 17, np.uint8)
        native[16:64, 20:180] = scene[index * 15:index * 15 + 48]
        frames.append(Frame(image=native, size=(200, 80), index=index))
    return scene, frames


def wait_until(predicate, timeout=8):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return True
        time.sleep(.005)
    return False


def test_latest_only_skipping_loses_motion_but_adjacent_frames_align():
    _, frames = motion_frames()
    latest = Stitcher()
    assert latest.feed(frames[0].image[16:64, 20:180]) is Outcome.PLACED
    assert latest.feed(frames[3].image[16:64, 20:180]) is Outcome.UNALIGNED
    ordered = Stitcher()
    for frame in frames:
        assert ordered.feed(frame.image[16:64, 20:180]) is Outcome.PLACED
    assert ordered.frame_rect == (0, 165, 160, 48)


def test_30fps_native_buffer_drains_in_order_under_100ms_feed(monkeypatch):
    scene, frames = motion_frames()
    subscribers = FrameSubscribers()
    source = SimpleNamespace(frame_subscribers=subscribers, _latest_frame=frames[0],
                             _stop=threading.Event(), capture_error=None)
    session = ScanSession(source, (.1, .2, .8, .6), poll_interval=.001)
    # This test explicitly requests archival FIFO capacity; realtime defaults
    # retain only the newest eight pending samples under sustained pressure.
    session._frame_buffer.max_frames = 24
    feed = session._stitcher.feed
    observed = []
    failures = []

    def slow_feed(crop, **kwargs):
        index = len(observed)
        try:
            assert crop.shape == (48, 160, 3)
            assert np.array_equal(crop, frames[index].image[16:64, 20:180])
            observed.append(index)
        except Exception as error:
            failures.append(error)
            raise
        time.sleep(.1)
        return feed(crop, **kwargs)

    monkeypatch.setattr(session._stitcher, 'feed', slow_feed)
    session.start()

    def produce():
        for frame in frames[1:]:
            time.sleep(1 / 30)
            frame.ts = time.time()
            source._latest_frame = frame
            subscribers.publish(frame)

    producer = threading.Thread(target=produce, daemon=True)
    producer.start()
    try:
        producer.join(timeout=2)
        assert not producer.is_alive()
        assert wait_until(lambda: session.snapshot()['placed'] == 12), session.snapshot()
        assert not failures
        status = session.snapshot()
        assert observed == list(range(12))
        assert status['sourceFrameIndex'] == 11
        assert status['bufferFrames'] == status['bufferBytes'] == status['bufferDropped'] == 0
        assert status['unaligned'] == 0
        # Exact original native BGR pixels, not a JPEG or resized display preview.
        assert np.array_equal(session.stop(), scene)
    finally:
        session.cancel()
        session._thread.join(timeout=1)
    assert not session._thread.is_alive()
    assert not subscribers._callbacks


def test_sustained_30fps_motion_coalesces_verified_keyframes_without_overflow(monkeypatch):
    count, step, height, width = 120, 3, 192, 160
    scene = np.random.default_rng(730).integers(0, 256, (height + (count - 1) * step, width, 3), np.uint8)
    subscribers = FrameSubscribers()
    first = Frame(image=scene[:height].copy(), size=(width, height), index=0)
    source = SimpleNamespace(frame_subscribers=subscribers, _latest_frame=first,
                             _stop=threading.Event(), capture_error=None)
    session = ScanSession(source, (0, 0, 1, 1), poll_interval=.001)
    assert session._frame_buffer is not None
    session._frame_buffer.max_frames = 24
    feed = session._stitcher.feed
    accepted_indices = []
    samples = []

    def slow_feed(crop, **kwargs):
        time.sleep(.1)
        outcome = feed(crop, **kwargs)
        if outcome in (Outcome.PLACED, Outcome.UNCHANGED):
            matches = [i for i in range(count) if np.array_equal(crop, scene[i * step:i * step + height])]
            assert len(matches) == 1
            accepted_indices.append(matches[0])
        return outcome

    monkeypatch.setattr(session._stitcher, 'feed', slow_feed)
    session.start()

    def produce():
        deadline = time.monotonic()
        for index in range(1, count):
            deadline += 1 / 30
            time.sleep(max(0, deadline - time.monotonic()))
            frame = Frame(image=scene[index * step:index * step + height].copy(),
                          size=(width, height), index=index)
            source._latest_frame = frame
            subscribers.publish(frame)
            samples.append(session.snapshot()['bufferFrames'])

    producer = threading.Thread(target=produce, daemon=True)
    producer.start()
    try:
        producer.join(timeout=7)
        assert not producer.is_alive()
        assert wait_until(lambda: session.snapshot()['sourceFrameIndex'] == count - 1
                          and session.snapshot()['bufferFrames'] == 0, timeout=8), session.snapshot()
        assert wait_until(lambda: session.snapshot()['height'] == len(scene), timeout=2), session.snapshot()
        status = session.snapshot()
        assert status['active'] and status['error'] is None
        assert status['bufferDropped'] == 0 and status['bufferCoalesced'] > 0
        assert max(samples) <= 24
        assert accepted_indices == sorted(set(accepted_indices))
        assert accepted_indices[-1] == count - 1
        assert 1 < len(accepted_indices) < count / 2
        assert np.array_equal(session.stop(), scene)
    finally:
        session.cancel()
        session._thread.join(timeout=1)
    assert not session._thread.is_alive()
    assert not subscribers._callbacks


def test_buffered_capture_age_does_not_discard_valid_pending_native_frame():
    _, frames = motion_frames()
    frames[0].ts = time.time() - 10
    subscribers = FrameSubscribers()
    source = SimpleNamespace(frame_subscribers=subscribers, _latest_frame=frames[0],
                             _stop=threading.Event(), capture_error=None)
    session = ScanSession(source, (.1, .2, .8, .6), poll_interval=.001)
    session.start()
    try:
        assert wait_until(lambda: session.snapshot()['placed'] == 1, timeout=2), session.snapshot()
        assert np.array_equal(session.stop(), frames[0].image[16:64, 20:180])
    finally:
        session.cancel()
        session._thread.join(timeout=1)


def test_stop_releases_subscriber_while_native_feed_is_blocked(monkeypatch):
    _, frames = motion_frames()
    subscribers = FrameSubscribers()
    source = SimpleNamespace(frame_subscribers=subscribers, _latest_frame=frames[0],
                             _stop=threading.Event(), capture_error=None)
    session = ScanSession(source, (.1, .2, .8, .6), poll_interval=.001)
    entered, release = threading.Event(), threading.Event()
    feed = session._stitcher.feed

    def blocked(crop, **kwargs):
        entered.set()
        assert release.wait(2)
        return feed(crop, **kwargs)

    monkeypatch.setattr(session._stitcher, 'feed', blocked)
    session.start()
    try:
        assert entered.wait(2)
        subscribers.publish(frames[1])
        began = time.monotonic()
        session.cancel()
        assert time.monotonic() - began < .25
        assert not subscribers._callbacks
        assert session.snapshot()['bufferFrames'] == session.snapshot()['bufferBytes'] == 0
    finally:
        release.set()
        session.cancel()
        session._thread.join(timeout=1)
    assert not session._thread.is_alive()
