from __future__ import annotations

import copy
import threading

import pytest
from test_templates import template
from test_vision import vision  # noqa: F401

from gamepilot.core.extensions import newtemplates


def payload():
    item, _ = template()
    return {
        "deviceId": "dev",
        "templates": [item],
        "confidence": 0.8,
        "regions": [{"id": "hand", "x": 0.1, "y": 0.1, "width": 0.101, "height": 0.101}],
    }


def test_cache_reuses_identical_roi_but_returns_current_frame_and_copies(vision, monkeypatch):  # noqa: F811
    calls = []

    def match(*args):
        calls.append(1)
        return {"detections": [{"label": "A", "box": {"x": 20, "y": 10, "width": 5, "height": 5}}], "ambiguous": 0}

    monkeypatch.setattr(newtemplates, "match_frame", match)
    request = payload()
    first = vision.match_templates(request)
    first["detections"][0]["box"]["x"] = 999
    vision.sessions.sessions["dev"].last_frame[80, 180] = 255  # Outside ROI.
    second = vision.match_templates(request)
    assert len(calls) == 1
    assert first["frameId"] != second["frameId"]
    assert first["imageBase64"] != second["imageBase64"]
    assert second["detections"][0]["box"]["x"] == 20
    # Right ceil edge is x=40, bottom ceil edge y=20; both belong to crop.
    vision.sessions.sessions["dev"].last_frame[20, 40] = 255
    vision.match_templates(request)
    assert len(calls) == 2
    changed = copy.deepcopy(request)
    changed["confidence"] = 0.9
    vision.match_templates(changed)
    assert len(calls) == 3
    changed["templates"][0]["rank"] = 13
    vision.match_templates(changed)
    assert len(calls) == 4
    # One-entry means going back to previous config recomputes.
    vision.match_templates(request)
    assert len(calls) == 5


def test_device_and_shape_are_part_of_cache_key(vision, monkeypatch):  # noqa: F811
    calls = []
    monkeypatch.setattr(
        newtemplates, "match_frame", lambda *args: calls.append(1) or {"detections": [], "ambiguous": 0}
    )
    request = payload()
    vision.match_templates(request)
    session = vision.sessions.sessions["dev"]
    vision.sessions.get = lambda ident: session
    vision.match_templates({**request, "deviceId": "other"})
    assert len(calls) == 2
    session.last_frame = session.last_frame[:90]
    vision.match_templates({**request, "deviceId": "other"})
    assert len(calls) == 3


def test_cancel_checked_on_cache_hit_and_errors_not_cached(vision, monkeypatch):  # noqa: F811
    calls = []

    def match(*args):
        calls.append(1)
        if len(calls) == 1:
            raise ValueError("failed scan")
        return {"detections": [], "ambiguous": 0}

    monkeypatch.setattr(newtemplates, "match_frame", match)
    with pytest.raises(ValueError, match="failed"):
        vision.match_templates(payload())
    vision.match_templates(payload())
    assert len(calls) == 2
    cancel = threading.Event()
    cancel.set()
    with pytest.raises(RuntimeError, match="cancelled"):
        vision.match_templates(payload(), cancel)
    assert len(calls) == 2
    vision.shutdown()
    assert vision._match_cache is None
