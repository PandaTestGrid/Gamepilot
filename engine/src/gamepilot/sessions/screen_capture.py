"""ScreenPane screenshot export and MP4 recording from the session's latest frames."""

from __future__ import annotations

import contextlib
import logging
import os
import tempfile
import threading
import time
from collections.abc import Callable
from fractions import Fraction
from pathlib import Path
from typing import TYPE_CHECKING, Any

import av
import cv2
import numpy as np

from ..core.frame import Frame

if TYPE_CHECKING:
    from .device import DeviceSession

logger = logging.getLogger("gamepilot.session")

DEFAULT_VIDEO_FPS = 15
MIN_VIDEO_FPS = 5
MAX_VIDEO_FPS = 30


def _target_path(path: str, extension: str) -> Path:
    raw = path.strip()
    if not raw:
        raise ValueError("保存路径不能为空")
    target = Path(raw).expanduser()
    if target.suffix.lower() != f".{extension}":
        target = target.with_suffix(f".{extension}")
    return target.resolve()


def _write_atomic(target: Path, data: bytes) -> None:
    target.parent.mkdir(parents=True, exist_ok=True)
    fd, temporary = tempfile.mkstemp(prefix=f".{target.name}.", suffix=".tmp", dir=str(target.parent))
    try:
        with os.fdopen(fd, "wb") as handle:
            handle.write(data)
        os.replace(temporary, target)
    except BaseException:
        with contextlib.suppress(OSError):
            os.unlink(temporary)
        raise


def _rgb_frame(image: np.ndarray, width: int, height: int) -> np.ndarray:
    if image.ndim == 2:
        rgb = cv2.cvtColor(image, cv2.COLOR_GRAY2RGB)
    elif image.shape[2] == 4:
        rgb = cv2.cvtColor(image, cv2.COLOR_BGRA2RGB)
    else:
        rgb = cv2.cvtColor(image, cv2.COLOR_BGR2RGB)
    if rgb.shape[1] != width or rgb.shape[0] != height:
        rgb = cv2.resize(rgb, (width, height), interpolation=cv2.INTER_AREA)
    return np.ascontiguousarray(rgb)


class ScreenCaptureService:
    """One screenshot saver and one steady-fps MP4 recorder per device session."""

    def __init__(self, session: DeviceSession) -> None:
        self.session = session
        self._video_lock = threading.RLock()
        self._video_cond = threading.Condition(self._video_lock)
        self._video_thread: threading.Thread | None = None
        self._video_stop: threading.Event | None = None
        self._video_unsubscribe: Callable[[], None] | None = None
        self._video_active = False
        self._video_closed = False
        self._video_path: Path | None = None
        self._video_fps = DEFAULT_VIDEO_FPS
        self._video_frames = 0
        self._video_started_at = 0.0
        self._video_error: str | None = None
        self._video_pending: Frame | None = None

    def save_screenshot(self, path: str) -> dict[str, Any]:
        target = _target_path(path, "png")
        with self.session._frame_ready:
            frame = self.session._latest_frame
        if frame is None:
            raise RuntimeError("当前没有可保存的画面")
        image = frame.image
        ok, encoded = cv2.imencode(".png", image)
        if not ok:
            raise RuntimeError("截图编码失败")
        data = encoded.tobytes()
        try:
            _write_atomic(target, data)
        except OSError as error:
            raise RuntimeError(f"截图写入失败：{error}") from error
        height, width = image.shape[:2]
        return {
            "path": str(target),
            "width": int(width),
            "height": int(height),
            "bytes": len(data),
        }

    def start_video_recording(self, path: str, fps: int = DEFAULT_VIDEO_FPS) -> dict[str, Any]:
        if isinstance(fps, bool) or not isinstance(fps, int) or not MIN_VIDEO_FPS <= fps <= MAX_VIDEO_FPS:
            raise ValueError(f"fps 必须是 {MIN_VIDEO_FPS} 到 {MAX_VIDEO_FPS} 之间的整数")
        target = _target_path(path, "mp4")
        with self._video_lock:
            if self._video_closed:
                raise RuntimeError("会话已关闭，不能录制")
            if self._video_active:
                raise RuntimeError("已有正在进行的屏幕录制，请先停止")
            with self.session._frame_ready:
                initial = self.session._latest_frame
            if initial is None:
                raise RuntimeError("当前没有可录制的画面")
            height, width = initial.image.shape[:2]
            if width < 2 or height < 2:
                raise RuntimeError("当前画面尺寸过小，不能录制")
            width -= width % 2
            height -= height % 2
            try:
                target.parent.mkdir(parents=True, exist_ok=True)
                container = av.open(str(target), mode="w", format="mp4")
                try:
                    stream = container.add_stream("libx264", rate=fps)
                    stream.width = width
                    stream.height = height
                    stream.pix_fmt = "yuv420p"
                    stream.options = {"preset": "veryfast", "crf": "23", "tune": "zerolatency"}
                except BaseException:
                    container.close()
                    raise
            except Exception as error:
                with contextlib.suppress(OSError):
                    target.unlink()
                raise RuntimeError(f"无法创建录屏文件：{error}") from error

            stop = threading.Event()
            self._video_active = True
            self._video_path = target
            self._video_fps = fps
            self._video_frames = 0
            self._video_started_at = time.time() * 1000.0
            self._video_error = None
            self._video_pending = initial
            self._video_stop = stop

            def on_frame(frame: Frame) -> None:
                with self._video_cond:
                    if not self._video_active or stop.is_set():
                        return
                    self._video_pending = frame

            self._video_unsubscribe = self.session.frame_subscribers.subscribe(on_frame)
            thread = threading.Thread(
                target=_record_loop,
                args=(self, container, stream, width, height, fps, initial, stop),
                name=f"screen-video-{self.session.device_id}",
                daemon=True,
            )
            self._video_thread = thread
            thread.start()
            return _status_locked(self)

    def video_recording_status(self) -> dict[str, Any]:
        with self._video_lock:
            result = _status_locked(self)
            if not self._video_active:
                self._video_error = None
            return result

    def stop_video_recording(self) -> dict[str, Any]:
        with self._video_lock:
            if not self._video_active or self._video_thread is None or self._video_stop is None:
                raise RuntimeError("当前没有正在进行的屏幕录制")
            stop = self._video_stop
            thread = self._video_thread
            path = self._video_path
            stop.set()
            self._video_cond.notify_all()
        thread.join(timeout=10)
        if thread.is_alive():
            raise RuntimeError("停止录屏超时，请稍后重试")
        with self._video_lock:
            result = _status_locked(self)
            result["active"] = False
            result["durationMs"] = max(0, round(time.time() * 1000.0 - self._video_started_at))
            if result["frames"] <= 0 and result["error"] is None:
                result["error"] = "没有录到画面"
            if result["frames"] <= 0 and path is not None:
                with contextlib.suppress(OSError):
                    path.unlink()
            self._video_active = False
            self._video_thread = None
            self._video_stop = None
            self._video_pending = None
            self._video_path = None
            self._video_frames = 0
            self._video_started_at = 0.0
            self._video_error = None
            unsubscribe = self._video_unsubscribe
            self._video_unsubscribe = None
            if unsubscribe is not None:
                unsubscribe()
            return result

    def close(self) -> None:
        with self._video_lock:
            self._video_closed = True
            if not self._video_active or self._video_thread is None or self._video_stop is None:
                unsubscribe = self._video_unsubscribe
                self._video_unsubscribe = None
            else:
                self._video_stop.set()
                self._video_cond.notify_all()
                thread = self._video_thread
                unsubscribe = None
                self._video_active = False
                self._video_thread = None
                self._video_stop = None
        if unsubscribe is not None:
            unsubscribe()
            return
        if "thread" in locals() and thread is not threading.current_thread():
            thread.join(timeout=5)
            with self._video_lock:
                if self._video_unsubscribe is not None:
                    callable_unsubscribe = self._video_unsubscribe
                    self._video_unsubscribe = None
                else:
                    callable_unsubscribe = None
            if callable_unsubscribe is not None:
                callable_unsubscribe()


def _status_locked(service: ScreenCaptureService) -> dict[str, Any]:
    elapsed_ms = max(0, round(time.time() * 1000.0 - service._video_started_at)) if service._video_active else 0
    return {
        "active": service._video_active,
        "path": str(service._video_path) if service._video_path is not None else None,
        "fps": service._video_fps,
        "frames": service._video_frames,
        "elapsedMs": elapsed_ms,
        "error": service._video_error,
    }

def _record_loop(
    service: ScreenCaptureService,
    container: av.container.OutputContainer,
    stream: av.video.stream.VideoStream,
    width: int,
    height: int,
    fps: int,
    initial: Frame,
    stop: threading.Event,
) -> None:
    interval = 1.0 / fps
    next_tick = time.monotonic()
    last = initial
    count = 0
    error: str | None = None
    try:
        while True:
            rgb = _rgb_frame(last.image, width, height)
            video_frame = av.VideoFrame.from_ndarray(rgb, format="rgb24")
            video_frame.pts = count
            video_frame.time_base = Fraction(1, fps)
            for packet in stream.encode(video_frame):
                container.mux(packet)
            count += 1
            with service._video_cond:
                service._video_frames = count
                if stop.is_set():
                    break
            next_tick += interval
            now = time.monotonic()
            if next_tick < now:
                next_tick = now
            with service._video_cond:
                delay = next_tick - time.monotonic()
                if delay > 0 and not stop.is_set():
                    service._video_cond.wait(timeout=delay)
                if stop.is_set():
                    break
                pending = service._video_pending
                service._video_pending = None
            if pending is not None:
                last = pending
    except Exception as caught:
        error = str(caught)
        logger.exception("屏幕录制失败（设备 %s）: %s", service.session.device_id, caught)
    finally:
        try:
            for packet in stream.encode():
                container.mux(packet)
        except Exception as caught:
            error = error or str(caught)
        finally:
            with contextlib.suppress(Exception):
                container.close()
        with service._video_cond:
            service._video_frames = count
            if error is not None:
                service._video_error = error
            service._video_active = False
            service._video_thread = None
