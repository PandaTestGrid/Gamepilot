"""画面变化门控：静止帧跳过、变化帧放行、心跳兜底。"""

from __future__ import annotations

import numpy as np

from gamepilot.core.change_gate import ChangeGate


def test_static_frames_are_skipped_until_heartbeat() -> None:
    gate = ChangeGate()
    frame = np.full((240, 320, 3), 30, dtype=np.uint8)

    assert gate.should_send(frame, now=0.0) is True
    assert gate.should_send(frame, now=0.5) is False
    assert gate.should_send(frame, now=1.9) is False
    assert gate.should_send(frame, now=2.0) is True


def test_changed_frame_is_sent() -> None:
    gate = ChangeGate()
    dark = np.zeros((120, 160, 3), dtype=np.uint8)
    bright = np.full((120, 160, 3), 200, dtype=np.uint8)

    assert gate.should_send(dark, now=0.0) is True
    assert gate.should_send(bright, now=0.1) is True
    assert gate.should_send(bright, now=0.2) is False


def test_empty_frame_and_reset() -> None:
    gate = ChangeGate()
    frame = np.full((60, 80, 3), 10, dtype=np.uint8)

    assert gate.should_send(np.empty((0, 0, 3), dtype=np.uint8), now=0.0) is False
    assert gate.should_send(frame, now=0.0) is True
    gate.reset()
    assert gate.should_send(frame, now=0.1) is True
