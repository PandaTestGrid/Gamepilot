from __future__ import annotations

import base64
import threading

import cv2
import numpy as np
import pytest
from test_vision import vision  # noqa: F401
from test_vision_match_cache import payload

from gamepilot.core.extensions import newtemplates


def test_pinned_match_uses_displayed_jpeg_not_new_capture(vision, monkeypatch):  # noqa: F811
    captured = vision.capture({"deviceId": "dev"})
    expected = cv2.imdecode(np.frombuffer(base64.b64decode(captured["imageBase64"]), np.uint8), cv2.IMREAD_COLOR)
    vision.sessions.sessions["dev"].last_frame[:] = 255
    seen = []

    def match(frame, *args):
        seen.append(frame.copy())
        return {"detections": [], "ambiguous": 0}

    monkeypatch.setattr(newtemplates, "match_frame", match)
    original_frame = vision._frame

    def forbidden(*args):
        raise AssertionError("Pinned match must not fetch the latest frame")

    monkeypatch.setattr(vision, "_frame", forbidden)
    result = vision.match_templates({**payload(), "frameId": captured["frameId"]})
    assert result["frameId"] == captured["frameId"]
    assert result["imageBase64"] == captured["imageBase64"]
    assert np.array_equal(seen[0], expected)
    vision.match_templates({**payload(), "frameId": captured["frameId"], "confidence": 0.9})
    assert len(seen) == 2 and np.array_equal(seen[1], expected)
    monkeypatch.setattr(vision, "_frame", original_frame)
    current = vision.match_templates(payload())
    assert current["frameId"] != captured["frameId"]
    assert np.all(seen[-1] == 255)
    with pytest.raises(ValueError, match="截图已失效"):
        vision.match_templates({**payload(), "frameId": captured["frameId"]})


@pytest.mark.parametrize("frame_id", [None, 123, "", "x" * 129])
def test_pinned_frame_id_validation(vision, frame_id):  # noqa: F811
    with pytest.raises(ValueError, match="frameId"):
        vision.match_templates({**payload(), "frameId": frame_id})


def test_pinned_foreign_missing_and_cancelled_frames_never_fall_back(vision, monkeypatch):  # noqa: F811
    with pytest.raises(ValueError, match="截图已失效"):
        vision.match_templates({**payload(), "frameId": "missing"})
    shown = vision.capture({"deviceId": "dev"})
    with pytest.raises(ValueError, match="截图已失效"):
        vision.match_templates({**payload(), "deviceId": "foreign", "frameId": shown["frameId"]})
    event = threading.Event()
    event.set()
    before = vision._display_frame
    with pytest.raises(RuntimeError, match="cancelled"):
        vision.match_templates({**payload(), "frameId": shown["frameId"]}, event)
    assert vision._display_frame == before
    vision.shutdown()
    assert vision._display_frame is None
