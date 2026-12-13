"""Realtime publication must support signed two-dimensional motion, not only y."""
from types import SimpleNamespace

import numpy as np
import pytest

from gamepilot.core.frame import Frame
from gamepilot.nav.scan import ScanSession
from gamepilot.sessions.frame_subscribers import FrameSubscribers

from .test_stitcher_multidirectional import world


@pytest.mark.parametrize('points', [
    [(250, 250), (320, 250), (390, 250), (250, 250), (180, 250)],
    [(250, 250), (310, 295), (370, 340), (250, 250), (190, 205)],
])
def test_scan_publishes_signed_horizontal_and_diagonal_native_growth(points):
    scene = world()
    subscribers = FrameSubscribers()
    source = SimpleNamespace(frame_subscribers=subscribers, _latest_frame=None)
    scan = ScanSession(source, (0, 0, 1, 1))
    scan._subscribe_frames()
    try:
        for index, (x, y) in enumerate(points):
            crop = scene[y:y + 320, x:x + 400].copy()
            subscribers.publish(Frame(image=crop, size=(400, 320), index=index))
            assert scan._consume_once()
            status = scan.snapshot()
            assert status['lastOutcome'] in ('placed', 'unchanged')
            assert status['frameRect'] == {'x': x - 250, 'y': y - 250, 'width': 400, 'height': 320}
            assert status['bufferFrames'] == 0
            assert status['error'] is None
        status = scan.snapshot()
        left, top = status['originX'], status['originY']
        width, height = status['width'], status['height']
        image = scan.stop()
        expected = scene[top + 250:top + 250 + height, left + 250:left + 250 + width]
        covered = scan._stitcher.coverage()
        assert width > 400
        assert height > 320 if points[1][1] != 250 else height == 320
        assert np.array_equal(image[covered], expected[covered])
    finally:
        scan.cancel()


def test_realtime_motion_burst_keeps_recent_samples_and_revalidates_overlap():
    scene = world()
    subscribers = FrameSubscribers()
    source = SimpleNamespace(frame_subscribers=subscribers, _latest_frame=None)
    scan = ScanSession(source, (0, 0, 1, 1))
    scan._subscribe_frames()
    try:
        initial = scene[250:570, 250:650].copy()
        subscribers.publish(Frame(image=initial, size=(400, 320), index=0))
        assert scan._consume_once()
        # Simulate the producer outrunning a slow registration call. Samples must
        # stay fresh, but a dropped prefix is never permission to guess placement.
        for index in range(1, 101):
            crop = scene[250:570, 250 + index:650 + index].copy()
            subscribers.publish(Frame(image=crop, size=(400, 320), index=index))
            assert scan.snapshot()['bufferFrames'] <= 8
        assert scan.snapshot()['bufferDropped'] == 92
        while scan.snapshot()['bufferFrames']:
            assert scan._consume_once()
        status = scan.snapshot()
        assert status['sourceFrameIndex'] == 100
        assert status['unaligned'] == 0
        assert status['frameRect'] == {'x': 100, 'y': 0, 'width': 400, 'height': 320}
        assert np.array_equal(scan.stop(), scene[250:570, 250:750])
    finally:
        scan.cancel()
