"""Atomic, freshness-gated JPEG snapshots of the existing device capture stream."""

from __future__ import annotations

import base64
import math
import threading
import time
from typing import Any, Protocol

import cv2

from .frame import Frame

_MAX_WAIT_SECONDS = 0.6
_MAX_AGE_SECONDS = 2.0
_MAX_DIMENSION = 1280
_JPEG_QUALITY = 75


class LiveFrameSession(Protocol):
    _frame_ready: threading.Condition
    _latest_frame: Frame | None


def target_screen_rect(session: Any) -> dict[str, float] | None:
    """Target window rect for overlay coordinates: physical pixels on Windows, points on macOS."""
    controller = getattr(session, "controller", None)
    getter = getattr(controller, "target_screen_rect", None)
    if not callable(getter):
        return None
    try:
        rect = getter()
    except Exception:
        return None
    if not rect or len(rect) != 4:
        return None
    try:
        x, y, width, height = (float(value) for value in rect)
    except (TypeError, ValueError):
        return None
    if not all(math.isfinite(value) for value in (x, y, width, height)) or width <= 0 or height <= 0:
        return None
    return {"x": x, "y": y, "width": width, "height": height}


def capture_live_frame(
    session: LiveFrameSession,
    *,
    after_index: int = -1,
    after_ts: float = 0,
    timeout_seconds: float = 0.6,
) -> dict[str, Any]:
    """Select one fresh published Frame under its condition, then encode it outside the lock.

    Source timestamps use time.time(), not the time of this RPC or JPEG encoding.
    CaptureService owns the stream; this function never starts another capture.
    """
    if isinstance(after_index, bool) or not isinstance(after_index, int) or after_index < -1:
        raise ValueError("after_index 必须是大于等于 -1 的整数")
    if not math.isfinite(after_ts) or after_ts < 0:
        raise ValueError("after_ts 必须是非负有限时间戳")
    if not math.isfinite(timeout_seconds) or timeout_seconds < 0:
        raise ValueError("timeout_seconds 必须是非负有限秒数")

    deadline = time.monotonic() + min(timeout_seconds, _MAX_WAIT_SECONDS)
    with session._frame_ready:
        while True:
            frame = session._latest_frame
            if (
                frame is not None
                and frame.index > after_index
                and math.isfinite(frame.ts)
                and frame.ts > after_ts
                and 0 <= time.time() - frame.ts <= _MAX_AGE_SECONDS
            ):
                break
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise RuntimeError("没有满足动作后时间与序号要求的新鲜画面，已停止以避免使用旧帧")
            session._frame_ready.wait(timeout=remaining)

    # Published Frame pixels are immutable (CaptureService copies at publication).
    # Retain this exact object even if a newer frame arrives while JPEG encoding.
    image = frame.image
    if image.ndim not in (2, 3) or image.size == 0:
        raise RuntimeError("新鲜画面图像无效，无法编码")
    height, width = image.shape[:2]
    if max(width, height) > _MAX_DIMENSION:
        scale = _MAX_DIMENSION / max(width, height)
        width, height = max(1, round(width * scale)), max(1, round(height * scale))
        image = cv2.resize(image, (width, height), interpolation=cv2.INTER_AREA)
    try:
        ok, encoded = cv2.imencode(".jpg", image, [int(cv2.IMWRITE_JPEG_QUALITY), _JPEG_QUALITY])
    except cv2.error as error:
        raise RuntimeError("新鲜画面 JPEG 编码失败") from error
    if not ok:
        raise RuntimeError("新鲜画面 JPEG 编码失败")
    return {
        "image": "data:image/jpeg;base64," + base64.b64encode(encoded.tobytes()).decode("ascii"),
        "index": frame.index,
        "ts": frame.ts,
        "width": int(width),
        "height": int(height),
        "target": target_screen_rect(session),
    }
