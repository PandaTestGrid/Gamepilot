"""ScreenPane screenshot and MP4 recording from the latest session frame."""

from __future__ import annotations

import threading
import time
from io import BytesIO
from pathlib import Path
from typing import Any, cast

import av
import cv2
import numpy as np
import pytest

from gamepilot.core.frame import Frame
from gamepilot.rpc.recording import register
from gamepilot.rpc.stdio import RpcServer
from gamepilot.sessions.frame_subscribers import FrameSubscribers
from gamepilot.sessions.screen_capture import ScreenCaptureService


class FakeSession:
    device_id = "screen-capture-test"

    def __init__(self, frame: np.ndarray | None = None) -> None:
        self._frame_ready = threading.Condition()
        self._latest_frame = None if frame is None else Frame(image=frame, size=(frame.shape[1], frame.shape[0]))
        self.frame_subscribers = FrameSubscribers()

    def publish(self, frame: np.ndarray) -> None:
        item = Frame(image=frame.copy(), size=(frame.shape[1], frame.shape[0]), ts=time.time())
        with self._frame_ready:
            self._latest_frame = item
        self.frame_subscribers.publish(item)


def solid(width: int, height: int, value: int) -> np.ndarray:
    return np.full((height, width, 3), value, dtype=np.uint8)


def test_screenshot_writes_png_from_latest_frame(tmp_path: Path) -> None:
    session: Any = FakeSession(solid(32, 18, 80))
    service = ScreenCaptureService(session)
    target = tmp_path / "shot"
    saved = service.save_screenshot(str(target))
    assert saved["path"] == str((tmp_path / "shot.png").resolve())
    assert (saved["width"], saved["height"]) == (32, 18)
    image = cv2.imread(saved["path"], cv2.IMREAD_COLOR)
    assert image is not None and image.shape == (18, 32, 3)


def test_screenshot_requires_a_latest_frame(tmp_path: Path) -> None:
    service = ScreenCaptureService(FakeSession())
    with pytest.raises(RuntimeError, match="没有可保存的画面"):
        service.save_screenshot(str(tmp_path / "empty.png"))
    with pytest.raises(ValueError, match="保存路径"):
        service.save_screenshot("   ")


def wait_for_frames(service: ScreenCaptureService, minimum: int, timeout: float = 3.0) -> dict[str, Any]:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        status = service.video_recording_status()
        if status["frames"] >= minimum:
            return status
        time.sleep(0.02)
    raise AssertionError(f"等待录屏帧超时: {service.video_recording_status()}")


def test_video_recording_writes_playable_mp4_and_crops_odd_size(tmp_path: Path) -> None:
    session: Any = FakeSession(solid(21, 13, 10))
    service = ScreenCaptureService(session)
    target = tmp_path / "clip.mp4"
    started = service.start_video_recording(str(target), fps=20)
    assert started["active"] is True and started["path"] == str(target.resolve())
    with pytest.raises(RuntimeError, match="已有正在进行"):
        service.start_video_recording(str(tmp_path / "second.mp4"), fps=20)

    session.publish(solid(21, 13, 140))
    wait_for_frames(service, 3)
    stopped = service.stop_video_recording()
    assert stopped["active"] is False
    assert stopped["frames"] >= 3
    assert stopped["durationMs"] >= 100
    assert stopped["error"] is None
    assert target.is_file() and target.stat().st_size > 0

    with av.open(str(target)) as container:
        frames = list(container.decode(video=0))
    assert len(frames) >= 3
    assert frames[0].width == 20 and frames[0].height == 12

    with pytest.raises(RuntimeError, match="没有正在进行"):
        service.stop_video_recording()


def test_close_finalizes_active_recording(tmp_path: Path) -> None:
    session: Any = FakeSession(solid(16, 12, 20))
    service = ScreenCaptureService(session)
    target = tmp_path / "closed.mp4"
    service.start_video_recording(str(target), fps=20)
    wait_for_frames(service, 2)
    service.close()
    assert target.is_file() and target.stat().st_size > 0
    with av.open(str(target)) as container:
        assert len(list(container.decode(video=0))) >= 2


class RecordingRpcManager:
    def __init__(self) -> None:
        self.calls: list[tuple[str, Any]] = []

    def get(self, device_id: str) -> RecordingRpcManager:
        assert device_id == "dev"
        return self

    def save_screenshot(self, path: str) -> dict[str, Any]:
        self.calls.append(("screenshot", path))
        return {"path": path, "width": 10, "height": 10, "bytes": 1}

    def start_video_recording(self, path: str, fps: int = 15) -> dict[str, Any]:
        self.calls.append(("start", path, fps))
        return {"active": True, "path": path, "fps": fps}

    def stop_video_recording(self) -> dict[str, Any]:
        self.calls.append(("stop",))
        return {"active": False}

    def video_recording_status(self) -> dict[str, Any]:
        self.calls.append(("status",))
        return {"active": False}


def test_rpc_forwards_screenshot_and_video_commands() -> None:
    server = RpcServer(BytesIO(), BytesIO())
    server._handlers.clear()
    manager = RecordingRpcManager()
    register(server, cast(Any, manager))
    server._handlers["recording.screenshot"]({"deviceId": "dev", "path": "a.png"})
    server._handlers["recording.video.start"]({"deviceId": "dev", "path": "a.mp4"})
    server._handlers["recording.video.start"]({"deviceId": "dev", "path": "b.mp4", "fps": 24})
    server._handlers["recording.video.status"]({"deviceId": "dev"})
    server._handlers["recording.video.stop"]({"deviceId": "dev"})
    assert manager.calls == [
        ("screenshot", "a.png"),
        ("start", "a.mp4", 15),
        ("start", "b.mp4", 24),
        ("status",),
        ("stop",),
    ]


@pytest.mark.parametrize("fps", [True, False, 4, 31, 15.0, "15", None])
def test_rpc_rejects_invalid_screen_video_fps(fps: object) -> None:
    server = RpcServer(BytesIO(), BytesIO())
    server._handlers.clear()
    manager = RecordingRpcManager()
    register(server, cast(Any, manager))
    with pytest.raises(ValueError, match="fps"):
        server._handlers["recording.video.start"]({"deviceId": "dev", "path": "a.mp4", "fps": fps})
    assert manager.calls == []
