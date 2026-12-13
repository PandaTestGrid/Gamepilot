"""Real device capture/push keeps advancing during a long-running scan consumer."""
from __future__ import annotations

import threading
import time
from itertools import pairwise
from pathlib import Path
from typing import Any

import numpy as np
import pytest

from gamepilot.devices.synthetic_test import SyntheticController
from gamepilot.nav.scan import ScanSession
from gamepilot.project import Project
from gamepilot.session import DeviceSession

from .test_scan import wait_until


@pytest.mark.parametrize("blocked_feed,width,height", [(False, 600, 500), (True, 600, 500), (True, 1920, 1080)])
def test_scan_does_not_stall_capture_and_frame_notifications(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, blocked_feed: bool, width: int, height: int,
) -> None:
    """Run dozens of actual JPEG pushes, not just a pair of stitcher calls.

    The blocked variant also proves scan never owns the device/session locks
    while running registration. The real variant exercises OpenCV concurrently
    with real DeviceSession JPEG encoding and frame-history publication.
    """
    controller = SyntheticController()
    controller.connect()
    world = np.random.default_rng(45).integers(0, 255, (height, width + 300, 3), np.uint8)
    sequence = 0

    def screenshot() -> np.ndarray:
        nonlocal sequence
        sequence += 1
        x = min(sequence * 2, 280)
        return world[:, x:x + width].copy()

    monkeypatch.setattr(controller, "screenshot", screenshot)
    pushed: list[tuple[float, int]] = []

    def emit(method: str, payload: dict[str, Any]) -> None:
        if method == "engine.frame":
            pushed.append((time.monotonic(), payload["index"]))

    device = DeviceSession("synthetic:scan-stream", controller, Project(root=str(tmp_path)).ensure(), emit, fps=30)
    device.set_stream_fps(30)
    roi = (.1, .1, .4, .4) if width == 1920 else (0, 0, 1, 1)
    scan = ScanSession(device, roi, poll_interval=.005)
    entered, release = threading.Event(), threading.Event()
    if blocked_feed:
        original = scan._stitcher.feed

        def blocked(*args: Any, **kwargs: Any) -> Any:
            entered.set()
            assert release.wait(5)
            return original(*args, **kwargs)

        monkeypatch.setattr(scan._stitcher, "feed", blocked)
    try:
        device.start()
        assert wait_until(lambda: len(pushed) >= 3)
        scan.start()
        if blocked_feed:
            assert entered.wait(2)
        began = time.monotonic()
        first_index = device.index
        count_before = len(pushed)
        assert wait_until(lambda: len(pushed) - count_before >= 40, timeout=3)
        elapsed = time.monotonic() - began
        assert elapsed < 2.5, f"stream slowed below 16fps: 40 pushes in {elapsed:.2f}s"
        assert device.index - first_index >= 39  # An already-indexed in-flight push can finish after count_before.
        window = pushed[count_before:]
        assert all(new[1] > old[1] for old, new in pairwise(window))
        assert max(new[0] - old[0] for old, new in pairwise(window)) < .5
        if not blocked_feed:
            assert scan.snapshot()["frames"] >= 4
            assert scan.snapshot()["placed"] >= 2
        began_stop = time.monotonic()
        scan.stop()
        assert time.monotonic() - began_stop < .2
    finally:
        scan.cancel()
        release.set()
        scan._thread.join(timeout=3)
        device.stop()
    assert not scan._thread.is_alive()
