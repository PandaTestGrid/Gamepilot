"""Real tracker + follower + runtime integration against a synthetic moving device."""
from __future__ import annotations

import threading
import time
from types import SimpleNamespace

import numpy as np

from gamepilot.nav.follow_runtime import FollowManager


def test_closed_loop_tracks_moves_and_releases_at_goal() -> None:
    world = np.random.default_rng(71).integers(20, 210, (240, 320, 3), dtype=np.uint8)

    class Device:
        def __init__(self) -> None:
            self.controller = SimpleNamespace(channel="scrcpy")
            self._stop = threading.Event()
            self._input_lock = threading.Lock()
            self._realtime_touches: dict[tuple[str, int], int] = {}
            self._realtime_keys: dict[tuple[str, int], int] = {}
            self._legacy_manual_touch = self._manual_touch = self.running = False
            self.x = 100
            self.events: list[dict] = []
            self.index = 0
            self.capture()

        def capture(self) -> None:
            self.index += 1
            self._latest_frame = SimpleNamespace(
                index=self.index, ts=time.time(), image=world[60:140, self.x - 40:self.x + 40].copy(),
            )

        def realtime_input(self, owner: str, event: dict) -> None:
            self.events.append(dict(event))
            if event["type"] == "release":
                self._realtime_touches.pop((owner, 0), None)
            elif event["phase"] == "down":
                self._realtime_touches[(owner, 0)] = 1
            elif event["phase"] == "up":
                self._realtime_touches.pop((owner, 0), None)
            elif event["phase"] == "move":
                # A physical short rightward joystick hold advances four map pixels.
                assert event["x"] > 0.5
                assert abs(event["y"] - 0.5) < 0.01
                self.x += 4
            self._manual_touch = bool(self._realtime_touches)

    device = Device()
    producer_stop = threading.Event()

    def produce() -> None:
        while not producer_stop.wait(0.03):
            device.capture()

    producer = threading.Thread(target=produce, daemon=True)
    producer.start()
    manager = FollowManager()
    try:
        status = manager.start(device, "synthetic", world, {
            "route": [[100, 100], [116, 100]],
            "tracking": {"roi": [0, 0, 1, 1], "scale": 1},
            "joystick": {"center": [0.5, 0.5], "radius": 0.1},
            "follow": {"steeringMode": "north-up", "tolerance": 2, "maxSeconds": 5},
            "calibrated": True,
        })
        run = manager.get(status["runId"])
        deadline = time.monotonic() + 4
        while run.active and time.monotonic() < deadline:
            run.heartbeat()
            time.sleep(0.02)
        result = run.snapshot()
        assert result["state"] == "arrived", result
        assert result["pose"]["x"] == 116
        assert not device._realtime_touches
        assert any(event.get("phase") == "move" for event in device.events)
        assert device.events[-1]["type"] == "release"
    finally:
        manager.shutdown()
        producer_stop.set()
        producer.join(timeout=1)
