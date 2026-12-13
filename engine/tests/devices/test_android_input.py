"""Realtime Android input must route exclusively through scrcpy."""

from __future__ import annotations

from unittest.mock import Mock

import pytest

from gamepilot.devices import android


@pytest.fixture
def controller() -> android.AndroidController:
    result = android.AndroidController(serial="test")
    result._connected = True
    result._client_device = Mock()
    result._scrcpy = Mock(alive=True)
    return result


def test_realtime_input_preserves_arguments_and_whitespace(controller: android.AndroidController) -> None:
    channel = controller._scrcpy
    controller.key_event("down", 29, repeat=3, metastate=0x1041)
    controller.key_event("up", 29)
    controller.scroll(0.1, 0.8, -0.5, 2, buttons=3)
    for text in (" a \n\tb \r\n", " ", "\n", "", "中文🙂"):
        controller.realtime_text(text)
    assert channel.key_event.call_args_list == [
        (("down", 29), {"repeat": 3, "metastate": 0x1041}),
        (("up", 29), {"repeat": 0, "metastate": 0}),
    ]
    channel.scroll.assert_called_once_with(0.1, 0.8, -0.5, 2, buttons=3)
    assert [call.args[0] for call in channel.realtime_text.call_args_list] == [" a \n\tb \r\n", " ", "\n", "", "中文🙂"]
    channel.key.assert_not_called()
    channel.swipe.assert_not_called()
    assert controller._client_device.mock_calls == []


INPUTS = [
    ("key_event", ("down", 29)),
    ("key_event", ("up", 29)),
    ("scroll", (0.5, 0.5, 0, 1)),
    ("realtime_text", (" \n",)),
]


@pytest.mark.parametrize("method,args", INPUTS)
def test_new_inputs_require_scrcpy(controller: android.AndroidController, method: str, args: tuple) -> None:
    controller._scrcpy = None
    with pytest.raises(RuntimeError, match="scrcpy"):
        getattr(controller, method)(*args)
    assert controller._client_device.mock_calls == []


@pytest.mark.parametrize("method,args", INPUTS)
def test_new_inputs_force_target_validation_before_send(
    controller: android.AndroidController, monkeypatch: pytest.MonkeyPatch, method: str, args: tuple
) -> None:
    channel = controller._scrcpy
    validation = Mock(side_effect=RuntimeError("wrong display"))
    monkeypatch.setattr(controller, "_validate_scrcpy_target", validation)
    with pytest.raises(RuntimeError, match="wrong display"):
        getattr(controller, method)(*args)
    validation.assert_called_once_with()
    assert channel.mock_calls == []
    assert controller._client_device.mock_calls == []


@pytest.mark.parametrize("method,args", INPUTS)
def test_dead_video_blocks_input(controller: android.AndroidController, method: str, args: tuple) -> None:
    channel = controller._scrcpy
    channel.alive = False
    with pytest.raises(RuntimeError, match="流中断"):
        getattr(controller, method)(*args)
    channel.close.assert_called_once()
    assert controller._scrcpy is None
    assert controller._client_device.mock_calls == []


@pytest.mark.parametrize("method,args", INPUTS)
@pytest.mark.parametrize("error", [BrokenPipeError("broken"), ConnectionError("lost"), OSError("failed")])
def test_broken_scrcpy_input_fails_without_adb_fallback(
    controller: android.AndroidController, method: str, args: tuple, error: OSError
) -> None:
    channel = controller._scrcpy
    target = getattr(channel, method)
    target.side_effect = error
    with pytest.raises(RuntimeError, match="控制通道断开"):
        getattr(controller, method)(*args)
    assert controller._scrcpy is None
    channel.close.assert_called_once()
    assert controller._client_device.mock_calls == []


@pytest.mark.parametrize("method,args", INPUTS)
def test_input_validation_error_propagates_without_reconnecting_or_fallback(
    controller: android.AndroidController, method: str, args: tuple
) -> None:
    channel = controller._scrcpy
    target = getattr(channel, method)
    target.side_effect = ValueError("bad input")
    with pytest.raises(ValueError, match="bad input"):
        getattr(controller, method)(*args)
    assert controller._scrcpy is channel
    channel.close.assert_not_called()
    assert controller._client_device.mock_calls == []


@pytest.mark.parametrize(
    "args",
    [("press", 29, 0, 0), ("down", True, 0, 0), ("down", -1, 0, 0), ("down", 29, -1, 0), ("down", 29, 0, 2**32)],
)
def test_key_event_validates_before_target_or_control(
    controller: android.AndroidController, monkeypatch: pytest.MonkeyPatch, args: tuple
) -> None:
    validation = Mock()
    monkeypatch.setattr(controller, "_validate_scrcpy_target", validation)
    with pytest.raises(ValueError):
        controller.key_event(*args)
    validation.assert_not_called()
    assert controller._scrcpy.mock_calls == []


def test_realtime_target_validation_is_throttled_but_legacy_force_is_preserved(
    controller: android.AndroidController, monkeypatch: pytest.MonkeyPatch
) -> None:
    controller._display_info = android.DisplayInfo(
        id=2, name="secondary", physical_id=42, size=(100, 200), top_app="game"
    )
    controller._last_display_check = 0.0
    probe = Mock(return_value="")
    monkeypatch.setattr(android, "_adb_shell", probe)
    monkeypatch.setattr(android.time, "monotonic", lambda: 100.0)
    controller._validate_scrcpy_target()
    controller._validate_scrcpy_target()
    assert probe.call_count == 1
    controller._validate_scrcpy_target(force=True)
    assert probe.call_count == 2


def test_realtime_text_rejects_non_string(controller: android.AndroidController) -> None:
    with pytest.raises(ValueError, match="字符串"):
        controller.realtime_text(None)
    assert controller._scrcpy.mock_calls == []
