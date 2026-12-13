"""Slow physical display probes must never block screenshot delivery."""

from __future__ import annotations

import threading
from unittest.mock import Mock

import numpy as np
import pytest

from gamepilot.devices import android


def make_controller():
    controller = android.AndroidController(serial="test", display=23, physical=42)
    controller._display_info = android.DisplayInfo(id=23, name="secondary", physical_id=42, top_app="game")
    image = np.zeros((2, 2, 3), np.uint8)
    channel = Mock(alive=True, frame_id=1)
    channel.latest_frame.return_value = image
    controller._scrcpy = channel
    return controller, channel, image


def blocked_probe(monkeypatch, result):
    entered, release = threading.Event(), threading.Event()

    def probe(*args):
        entered.set()
        assert release.wait(5)
        return result

    mock = Mock(side_effect=probe)
    monkeypatch.setattr(android, "_adb_shell", mock)
    return entered, release, mock


def finish(controller, release):
    thread = controller._display_check_thread
    release.set()
    if thread is not None:
        thread.join(2)
        assert not thread.is_alive()


def test_capture_returns_during_blocked_probe_and_bounds_thread_count(monkeypatch):
    controller, channel, image = make_controller()
    entered, release, probe = blocked_probe(monkeypatch, "")
    try:
        assert controller.screenshot() is image
        assert entered.wait(1)
        for _ in range(30):
            assert controller.screenshot() is image
        assert probe.call_count == 1
        channel.close.assert_not_called()
    finally:
        finish(controller, release)


def test_error_is_recorded_then_surface_on_next_capture_not_worker(monkeypatch):
    controller, channel, image = make_controller()
    entered, release, _ = blocked_probe(monkeypatch, "changed")
    monkeypatch.setattr(android, "parse_display_infos", lambda dump: {42: (2, "screen")})
    monkeypatch.setattr(controller, "_resolve_display", lambda: None)
    try:
        assert controller.screenshot() is image
        assert entered.wait(1)
    finally:
        finish(controller, release)
    channel.close.assert_not_called()
    assert controller._scrcpy is channel
    with pytest.raises(RuntimeError, match="屏号已变化"):
        controller.screenshot()
    channel.close.assert_called_once()


@pytest.mark.parametrize("action", ["replace", "close"])
def test_stale_probe_cannot_close_replacement_channel(monkeypatch, action):
    controller, _old, image = make_controller()
    entered, release, probe = blocked_probe(monkeypatch, "changed")
    monkeypatch.setattr(android, "parse_display_infos", lambda dump: {42: (2, "screen")})
    try:
        assert controller.screenshot() is image
        assert entered.wait(1)
        if action == "close":
            controller.close()
        replacement = Mock(alive=True, frame_id=2)
        replacement.latest_frame.return_value = image
        controller._scrcpy = replacement
        # Even replacement screenshots cannot spawn a second blocking probe.
        assert controller.screenshot() is image
        assert probe.call_count == 1
    finally:
        finish(controller, release)
    replacement.close.assert_not_called()
    assert controller._display_check_error is None


def test_force_validation_still_waits_and_rejects_before_input(monkeypatch):
    controller, channel, _ = make_controller()
    monkeypatch.setattr(android, "_adb_shell", lambda *args: "changed")
    monkeypatch.setattr(android, "parse_display_infos", lambda dump: {42: (2, "screen")})
    monkeypatch.setattr(controller, "_resolve_display", lambda: None)
    with pytest.raises(RuntimeError, match="屏号已变化"):
        controller._validate_scrcpy_target(force=True)
    channel.close.assert_called_once()
    assert controller._display_check_thread is None
