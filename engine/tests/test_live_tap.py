"""Coordinate contract between ModelBest FC and the desktop input tools."""

import json

import pytest

from gamepilot.core.live_video import normalize_event


def _event(arguments: object) -> dict:
    return {
        "type": "response.tool_call.done",
        "tool_call_id": "tap-one",
        "call": {"name": "tap_screen", "arguments": arguments},
    }


@pytest.mark.parametrize(
    ("args", "x", "y", "button"),
    [
        ({"point": "0,1"}, 0, 1, "left"),
        ('{"point":"0.42, 0.71","button":"right"}', 0.42, 0.71, "right"),
        ({"point": "(.2，.7)"}, 0.2, 0.7, "left"),
        ({"point": "[0.15,0.70]"}, 0.15, 0.7, "left"),
        ({"point": [0.27, 0.1]}, 0.27, 0.1, "left"),
        ({"x": 0.5, "y": 0.25}, 0.5, 0.25, "left"),
        ('{"x":"0.75","y":"0.21","button":"right"}', 0.75, 0.21, "right"),
    ],
)
def test_tap_normalizes_complete_points(args: object, x: float, y: float, button: str) -> None:
    (event,) = normalize_event(_event(args))
    assert event["type"] == "tool_call" and event["toolName"] == "tap_screen"
    assert json.loads(event["arguments"]) == {"x": x, "y": y, "button": button}


@pytest.mark.parametrize(
    "args",
    [
        None, {}, "not json", {"x": 0.3}, {"y": 0.1}, {"point": 0.3},
        {"point": "0.25,"}, {"point": "0.4,0.5,0.6"}, {"point": "0.1,2"},
        {"point": "340,500"}, {"point": "-0.2,0.7"}, {"point": "NaN,0.5"},
        {"point": [True, 0.5]}, {"point": [0.1, None]}, {"x": float("nan"), "y": 0.5},
        {"point": "0.2,0.3", "x": 0.9, "y": 0.7}, {"point": "0.2,0.3", "button": "middle"},
        '{"point":"0.5,0.4","point":"0.9,0.9"}',
    ],
)
def test_tap_rejects_partial_ambiguous_or_out_of_bounds_data(args: object) -> None:
    (event,) = normalize_event(_event(args))
    assert event["type"] == "tool_error" and "未发送点击" in event["message"]


def test_provider_error_overrides_even_valid_looking_arguments() -> None:
    event = _event({"point": "0.1,0.2"})
    event["error"] = {"message": "bad tool call"}
    assert normalize_event(event)[0]["type"] == "tool_error"
