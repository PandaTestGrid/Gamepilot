"""Exercise the real capture producer while realtime input ownership stays held."""
from __future__ import annotations

import base64

import cv2
import numpy as np
import pytest

from gamepilot.devices.synthetic_test import SyntheticController
from gamepilot.nav.scan import ScanSession
from gamepilot.project import Project
from gamepilot.sessions.device import DeviceSession

from .test_scan import wait_until, world_texture

OWNER = "manual:12345678-1234-1234-1234-123456789abc"


class MovingMapController(SyntheticController):
    """Synthetic pixels with the same realtime capability contract as scrcpy."""

    scheme = "android"

    def __init__(self) -> None:
        super().__init__(width=100, height=100)
        self.channel = "scrcpy"
        self.world = world_texture(180, 100)
        self.offset = 0

    def screenshot(self) -> np.ndarray:
        offset = self.offset
        return self.world[:, offset:offset + self.width].copy()

    def key_event(self, *_args, **_kwargs) -> None:
        pass

    def scroll(self, *_args, **_kwargs) -> None:
        pass

    def realtime_text(self, *_args, **_kwargs) -> None:
        pass


@pytest.mark.parametrize("stream_fps", [0, 15])
def test_capture_and_preview_grow_before_realtime_touch_release(tmp_path, stream_fps):
    controller = MovingMapController()
    controller.connect()
    source = DeviceSession("android:scan", controller, Project(root=str(tmp_path)).ensure(), lambda *_: None)
    source.set_stream_fps(stream_fps)
    scan = ScanSession(source, (0, 0, 1, 1), poll_interval=.01)
    source.start()
    scan.start()
    try:
        assert wait_until(lambda: scan.snapshot()["placed"] == 1)
        before = scan.snapshot()
        source.realtime_input(OWNER, {"type": "touch", "phase": "down", "pointerId": 0, "x": .2, "y": .3})
        assert source._manual_touch
        for offset in (20, 40, 60):
            previous_index = source._latest_frame.index
            controller.offset = offset
            source.realtime_input(OWNER, {"type": "touch", "phase": "move", "pointerId": 0, "x": .4, "y": .3})
            assert wait_until(lambda expected=100 + offset: scan.snapshot()["width"] == expected)
            status = scan.snapshot()
            assert source._latest_frame.index > previous_index
            assert status["active"] and source._manual_touch
            assert status["placed"] >= offset // 20 + 1
            assert status["preview"] != before["preview"]
            encoded = np.frombuffer(base64.b64decode(status["preview"].split(",", 1)[1]), dtype=np.uint8)
            preview = cv2.imdecode(encoded, cv2.IMREAD_COLOR)
            np.testing.assert_array_equal(preview, controller.world[:, :100 + offset])
        source.realtime_input(OWNER, {"type": "release"})
        assert not source._manual_touch
        np.testing.assert_array_equal(scan.stop(), controller.world[:, :160])
    finally:
        scan.cancel()
        source.stop()
