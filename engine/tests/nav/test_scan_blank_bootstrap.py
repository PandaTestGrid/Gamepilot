"""Blank native captures wait; first structured content starts a real origin."""
from __future__ import annotations

import os
import threading
from pathlib import Path
from types import SimpleNamespace

import cv2
import numpy as np

from gamepilot.core.frame import Frame
from gamepilot.nav.scan import ScanSession
from gamepilot.sessions.frame_subscribers import FrameSubscribers


def blank_frame():
    root = os.environ.get('GAMEPILOT_REAL_REGISTRATION_FIXTURES')
    if root:
        image = cv2.imread(str(Path(root) / '3cfb260db1ef47e2879bb4bdf830b621' / 'reference.png'))
        assert image is not None
        return image
    y, x = np.mgrid[:518, :404]
    gray = np.clip(80 + x * .05 + y * .03, 0, 255).astype(np.uint8)
    return cv2.cvtColor(gray, cv2.COLOR_GRAY2BGR)


def new_session():
    blank = blank_frame()
    h, w = blank.shape[:2]
    source = SimpleNamespace(frame_subscribers=FrameSubscribers(),
                             _latest_frame=Frame(blank, (w, h), index=0),
                             _stop=threading.Event(), capture_error=None)
    session = ScanSession(source, (0, 0, 1, 1), poll_interval=.001)
    session._subscribe_frames()
    assert session._consume_once()
    return session, source, blank


def offer(session, source, image, index):
    h, w = image.shape[:2]
    frame = Frame(image.copy(), (w, h), index=index)
    source._latest_frame = frame
    source.frame_subscribers.publish(frame)
    consumed = session._consume_once()
    if not consumed:
        # Producer exact-duplicate coalescing correctly avoids enqueueing a
        # second identical blank observation; no fake registration is needed.
        assert session._frame_buffer.snapshot()['frames'] == 0


def text_world(height, width):
    page = np.full((height, width, 3), 255, np.uint8)
    for row in range(25, height - 10, 47):
        cv2.putText(page, f'Unique news {row} report', (25, row),
                    cv2.FONT_HERSHEY_SIMPLEX, .6, (30, 30, 30), 1)
        cv2.putText(page, f'Native source line {row * 13}', (25, row + 19),
                    cv2.FONT_HERSHEY_SIMPLEX, .45, (70, 70, 70), 1)
    return page


def test_stop_while_only_blank_keeps_no_map_and_releases_source():
    session, source, blank = new_session()
    try:
        for index in range(1, 21):
            ok, encoded = cv2.imencode('.jpg', blank, [cv2.IMWRITE_JPEG_QUALITY, 75 + index % 12])
            assert ok
            offer(session, source, cv2.imdecode(encoded, cv2.IMREAD_COLOR), index)
        status = session.snapshot()
        assert status['placed'] == 0 and status['frameRect'] is None
        assert status['lastOutcome'] == 'waiting-content'
        assert status['unaligned'] == 0 and status['error'] is None
        assert session.stop() is None
        assert not source.frame_subscribers._callbacks
    finally:
        session.cancel()


def test_blank_then_native_text_scroll_pause_resume_has_no_invented_blank_span():
    session, source, blank = new_session()
    h, w = blank.shape[:2]
    world = text_world(h + 120, w)
    try:
        for index in range(1, 21):
            offer(session, source, blank, index)
        offer(session, source, world[:h], 21)
        assert session.snapshot()['frameRect'] == {'x': 0, 'y': 0, 'width': w, 'height': h}
        for index, top in enumerate((20, 40, 60), start=22):
            offer(session, source, world[top:top + h], index)
        before = session.snapshot()
        session.set_paused(True)
        source.frame_subscribers.publish(Frame(world[80:80 + h], (w, h), index=25))
        assert not session._consume_once()
        assert session.snapshot()['placed'] == before['placed']
        session.set_paused(False)
        for index, top in ((26, 80), (27, 100)):
            offer(session, source, world[top:top + h], index)
        status = session.snapshot()
        assert status['placed'] == 6 and status['unaligned'] == 0
        assert status['frameRect']['y'] == 100
        assert status['height'] == h + 100
        assert np.array_equal(session.stop(), world[:h + 100])
    finally:
        session.cancel()


def test_blank_return_never_replaces_accepted_native_reference(monkeypatch):
    session, source, blank = new_session()
    h, w = blank.shape[:2]
    world = text_world(h + 60, w)
    try:
        offer(session, source, world[:h], 1)
        reference = session._stitcher.last_reference
        register = __import__('gamepilot.nav.stitcher', fromlist=['register']).register
        def forbidden(*args, **kwargs):
            raise AssertionError('blank must never run registration')
        monkeypatch.setattr('gamepilot.nav.stitcher.register', forbidden)
        offer(session, source, blank, 2)
        assert session._stitcher.last_reference is reference
        assert session.snapshot()['placed'] == 1
        monkeypatch.setattr('gamepilot.nav.stitcher.register', register)
        offer(session, source, world[40:40 + h], 3)
        assert session.snapshot()['placed'] == 2 and session.snapshot()['unaligned'] == 0
        assert np.array_equal(session.stop(), world[:h + 40])
    finally:
        session.cancel()
