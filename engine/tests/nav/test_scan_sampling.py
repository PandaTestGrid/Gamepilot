"""Two-Hz admission happens before pixel work without hiding source liveness."""
from types import SimpleNamespace

import numpy as np
import pytest

from gamepilot.nav import scan_frame_buffer
from gamepilot.nav.scan import PROCESS_INTERVAL, ScanSession
from gamepilot.nav.scan_frame_buffer import NativeScanFrameBuffer
from gamepilot.sessions.frame_subscribers import FrameSubscribers


def frame(index):
    return SimpleNamespace(index=index, ts=0., image=np.full((32, 32, 3), index * 10, np.uint8))


def test_two_hz_admission_precedes_crop_and_keeps_source_alive(monkeypatch):
    clock = [0.]
    monkeypatch.setattr(scan_frame_buffer.time, "monotonic", lambda: clock[0])
    original = scan_frame_buffer.crop_roi
    crops = []

    def crop(image, roi):
        crops.append(image)
        return original(image, roi)

    monkeypatch.setattr(scan_frame_buffer, "crop_roi", crop)
    buffer = NativeScanFrameBuffer((0, 0, 1, 1), sample_interval=PROCESS_INTERVAL)
    for index, now in enumerate((0., .1, .499, .5, .9, 1.), start=1):
        clock[0] = now
        buffer.offer(frame(index))
        assert buffer.last_arrived == now
    assert [item.index for item in buffer.candidates()] == [1, 4, 6]
    assert len(crops) == 3
    assert buffer.gaps == 0
    assert buffer.snapshot()["dropped"] == 0


def test_sampling_does_not_catch_up_after_idle(monkeypatch):
    clock = [0.]
    monkeypatch.setattr(scan_frame_buffer.time, "monotonic", lambda: clock[0])
    buffer = NativeScanFrameBuffer((0, 0, 1, 1), sample_interval=PROCESS_INTERVAL)
    buffer.offer(frame(1))
    clock[0] = 10.
    buffer.offer(frame(2))
    buffer.offer(frame(3))
    assert [item.index for item in buffer.candidates()] == [1, 2]


def test_slow_scan_keeps_only_latest_pending_sample(monkeypatch):
    clock = [0.]
    monkeypatch.setattr(scan_frame_buffer.time, "monotonic", lambda: clock[0])
    source = SimpleNamespace(frame_subscribers=FrameSubscribers(), _latest_frame=None)
    scan = ScanSession(source, (0, 0, 1, 1))
    try:
        scan._subscribe_frames()
        for index in range(1, 7):
            clock[0] = index * .5
            source.frame_subscribers.publish(frame(index))
        assert [item.index for item in scan._frame_buffer.candidates()] == [6]
        assert scan._frame_buffer.snapshot()["dropped"] == 5
    finally:
        scan.cancel()


@pytest.mark.parametrize("buffered", [False, True])
def test_scan_default_and_resume_keep_two_hz(buffered):
    source = SimpleNamespace(frame_subscribers=FrameSubscribers()) if buffered else SimpleNamespace()
    scan = ScanSession(source, (0, 0, 1, 1))
    try:
        assert PROCESS_INTERVAL == .5
        if buffered:
            assert scan._frame_buffer.sample_interval == .5
            assert scan._frame_buffer.max_frames == 1
            scan.set_paused(True)
            scan.set_paused(False)
            assert scan._frame_buffer.sample_interval == .5
            assert scan._frame_buffer.max_frames == 1
    finally:
        scan.cancel()
