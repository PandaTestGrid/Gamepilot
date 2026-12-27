"""多开网格预览：降采样只影响推流 JPEG，逻辑分辨率保持不变。"""

from __future__ import annotations

import base64
from pathlib import Path
from typing import Any

import cv2
import numpy as np

from gamepilot.core.frame import Frame
from gamepilot.devices.synthetic_test import SyntheticController
from gamepilot.project import Project
from gamepilot.session import DeviceSession


def _session(tmp_path: Path) -> tuple[DeviceSession, list[dict[str, Any]]]:
    controller = SyntheticController()
    controller.connect()
    events: list[dict[str, Any]] = []
    session = DeviceSession(
        "synthetic:stream-preview",
        controller,
        Project(root=str(tmp_path)).ensure(),
        lambda method, params: events.append(params) if method == "engine.frame" else None,
    )
    session.set_stream_fps(30)
    return session, events


def test_stream_preview_downscales_jpeg_and_history_dimensions(tmp_path: Path) -> None:
    session, events = _session(tmp_path)
    session.set_stream_preview(64, 60)
    frame = Frame(image=np.zeros((200, 400, 3), dtype=np.uint8), size=(400, 200), index=1)

    session._emit_frame(frame, [])

    payload = events[-1]
    assert payload["resolution"] == [400, 200]
    jpeg = base64.b64decode(payload["jpeg"])
    decoded = cv2.imdecode(np.frombuffer(jpeg, np.uint8), cv2.IMREAD_COLOR)
    assert decoded is not None and decoded.shape[:2] == (32, 64)
    meta = session.frame_meta()
    assert (meta["width"], meta["height"]) == (64, 32)


def test_clearing_stream_preview_restores_full_resolution(tmp_path: Path) -> None:
    session, events = _session(tmp_path)
    session.set_stream_preview(64, 60)
    frame = Frame(image=np.zeros((200, 400, 3), dtype=np.uint8), size=(400, 200), index=1)
    session._emit_frame(frame, [])
    assert cv2.imdecode(np.frombuffer(base64.b64decode(events[-1]["jpeg"]), np.uint8), cv2.IMREAD_COLOR).shape[:2] == (
        32,
        64,
    )

    session.set_stream_preview(0, 0)
    session._emit_frame(frame, [])

    full = cv2.imdecode(np.frombuffer(base64.b64decode(events[-1]["jpeg"]), np.uint8), cv2.IMREAD_COLOR)
    assert full.shape[:2] == (200, 400)
    meta = session.frame_meta()
    assert (meta["width"], meta["height"]) == (400, 200)
