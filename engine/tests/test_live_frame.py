"""Fresh live snapshots preserve the source frame and never fall back to stale pixels."""

from __future__ import annotations

import base64
import threading
import time
from typing import Any

import cv2
import numpy as np
import pytest

from gamepilot.core import live_frame
from gamepilot.core.frame import Frame


class FakeSession:
    def __init__(self, frame: Frame | None = None) -> None:
        self._frame_ready = threading.Condition(threading.Lock())
        self._latest_frame = frame

    def publish(self, frame: Frame) -> None:
        with self._frame_ready:
            self._latest_frame = frame
            self._frame_ready.notify_all()


def make_frame(index: int = 3, ts: float | None = None, width: int = 40, height: int = 20) -> Frame:
    image = np.full((height, width, 3), (15, 80, 190), dtype=np.uint8)
    return Frame(image=image, size=(width, height), index=index, ts=time.time() if ts is None else ts)


def decode(result: dict[str, Any]) -> np.ndarray:
    prefix = "data:image/jpeg;base64,"
    assert result["image"].startswith(prefix)
    raw = base64.b64decode(result["image"][len(prefix) :], validate=True)
    image = cv2.imdecode(np.frombuffer(raw, dtype=np.uint8), cv2.IMREAD_COLOR)
    assert image is not None
    return image


def test_fresh_frame_preserves_metadata_and_pixels_without_upscaling() -> None:
    frame = make_frame()
    before = frame.image.copy()
    result = live_frame.capture_live_frame(FakeSession(frame), timeout_seconds=0)
    assert (result["index"], result["ts"], result["width"], result["height"]) == (3, frame.ts, 40, 20)
    image = decode(result)
    assert image.shape == before.shape
    assert np.max(np.abs(image.astype(int) - before.astype(int))) <= 4
    np.testing.assert_array_equal(frame.image, before)


@pytest.mark.parametrize(
    "width,height,expected", [(2560, 1440, (1280, 720)), (1440, 2560, (720, 1280)), (2560, 1, (1280, 1))]
)
def test_large_frame_downscales_long_edge(width: int, height: int, expected: tuple[int, int]) -> None:
    frame = make_frame(width=width, height=height)
    result = live_frame.capture_live_frame(FakeSession(frame), timeout_seconds=0)
    assert (result["width"], result["height"]) == expected
    assert decode(result).shape[:2] == (expected[1], expected[0])
    assert frame.image.shape[:2] == (height, width)
    assert result["ts"] == frame.ts


@pytest.mark.parametrize("case", ["missing", "old", "same_index", "same_ts", "future", "nan_ts"])
def test_unusable_frame_never_falls_back_to_cached_pixels(case: str, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(time, "time", lambda: 100.0)
    frame = None if case == "missing" else make_frame(ts=99.0)
    kwargs: dict[str, Any] = {"timeout_seconds": 0}
    if case == "old":
        frame = make_frame(ts=97.999)
    elif case == "same_index":
        kwargs["after_index"] = 3
    elif case == "same_ts":
        kwargs["after_ts"] = 99.0
    elif case == "future":
        frame = make_frame(ts=100.001)
    elif case == "nan_ts":
        frame = make_frame(ts=float("nan"))
    with pytest.raises(RuntimeError, match="新鲜画面"):
        live_frame.capture_live_frame(FakeSession(frame), **kwargs)


def test_exact_age_boundary_is_accepted_and_strict_action_barriers_are_satisfied(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(time, "time", lambda: 100.0)
    frame = make_frame(index=4, ts=98.0)
    result = live_frame.capture_live_frame(FakeSession(frame), after_index=3, after_ts=97.99, timeout_seconds=0)
    assert result["index"] == 4 and result["ts"] == 98.0


def test_wait_releases_condition_and_accepts_new_publication(monkeypatch: pytest.MonkeyPatch) -> None:
    session = FakeSession(make_frame(index=3))
    waiting = threading.Event()
    original_wait = session._frame_ready.wait

    def wait(timeout: float | None = None) -> bool:
        waiting.set()
        return original_wait(timeout)

    monkeypatch.setattr(session._frame_ready, "wait", wait)
    result: list[dict[str, Any]] = []
    errors: list[BaseException] = []
    assert session._latest_frame is not None
    old_ts = session._latest_frame.ts

    def capture() -> None:
        try:
            result.append(live_frame.capture_live_frame(session, after_index=3, after_ts=old_ts))
        except BaseException as error:
            errors.append(error)

    worker = threading.Thread(target=capture)
    worker.start()
    try:
        assert waiting.wait(1), "capture did not enter condition wait"
        fresh = make_frame(index=4, ts=max(time.time(), old_ts + 0.000001))
        session.publish(fresh)
    finally:
        worker.join(1)
    assert not worker.is_alive()
    assert not errors
    assert result[0]["index"] == 4 and result[0]["ts"] == fresh.ts


def test_timeout_caps_wait_at_600ms_and_rechecks_spurious_notifications(monkeypatch: pytest.MonkeyPatch) -> None:
    session = FakeSession()
    now = [0.0]
    waits: list[float] = []
    monkeypatch.setattr(time, "monotonic", lambda: now[0])

    def wait(timeout: float | None = None) -> bool:
        assert timeout is not None
        waits.append(timeout)
        now[0] += min(timeout, 0.2)
        return True

    monkeypatch.setattr(session._frame_ready, "wait", wait)
    with pytest.raises(RuntimeError, match="新鲜画面"):
        live_frame.capture_live_frame(session, timeout_seconds=10)
    assert now[0] == pytest.approx(0.6)
    assert len(waits) == 3
    assert waits[0] == pytest.approx(0.6)


def test_encoding_happens_outside_lock_and_preserves_selected_frame(monkeypatch: pytest.MonkeyPatch) -> None:
    selected = make_frame(index=7)
    replacement = make_frame(index=8, width=60, height=30)
    replacement.image[:] = (200, 20, 10)
    session = FakeSession(selected)
    original_encode = cv2.imencode
    calls: list[list[int]] = []

    def encode(extension: str, image: np.ndarray, params: list[int]) -> tuple[bool, np.ndarray]:
        assert session._frame_ready.acquire(blocking=False), "JPEG encoder must not hold frame condition"
        try:
            session._latest_frame = replacement
        finally:
            session._frame_ready.release()
        assert image is selected.image
        calls.append(params)
        return original_encode(extension, image, params)

    monkeypatch.setattr(cv2, "imencode", encode)
    result = live_frame.capture_live_frame(session, timeout_seconds=0)
    assert (result["index"], result["ts"], result["width"], result["height"]) == (7, selected.ts, 40, 20)
    assert calls == [[int(cv2.IMWRITE_JPEG_QUALITY), 75]]
    assert decode(result)[0, 0, 2] > 180


@pytest.mark.parametrize(
    "kwargs",
    [
        {"after_index": -2},
        {"after_index": True},
        {"after_ts": -1},
        {"after_ts": float("nan")},
        {"timeout_seconds": -1},
        {"timeout_seconds": float("inf")},
    ],
)
def test_invalid_barriers_or_timeout_fail_closed(kwargs: dict[str, Any]) -> None:
    with pytest.raises(ValueError):
        live_frame.capture_live_frame(FakeSession(make_frame()), **kwargs)


def test_invalid_image_and_failed_encoder_raise_clear_errors(monkeypatch: pytest.MonkeyPatch) -> None:
    frame = make_frame()
    frame.image = np.empty((0, 0, 3), dtype=np.uint8)
    with pytest.raises(RuntimeError, match="图像无效"):
        live_frame.capture_live_frame(FakeSession(frame), timeout_seconds=0)
    monkeypatch.setattr(cv2, "imencode", lambda *_args: (False, None))
    with pytest.raises(RuntimeError, match="JPEG 编码失败"):
        live_frame.capture_live_frame(FakeSession(make_frame()), timeout_seconds=0)


def test_encoder_exception_is_wrapped(monkeypatch: pytest.MonkeyPatch) -> None:
    def broken_encode(*_args: Any) -> None:
        raise cv2.error("test encoding error")

    monkeypatch.setattr(cv2, "imencode", broken_encode)
    with pytest.raises(RuntimeError, match="JPEG 编码失败"):
        live_frame.capture_live_frame(FakeSession(make_frame()), timeout_seconds=0)


def test_grayscale_frame_is_supported() -> None:
    frame = make_frame()
    frame.image = np.full((20, 40), 90, dtype=np.uint8)
    result = live_frame.capture_live_frame(FakeSession(frame), timeout_seconds=0)
    assert decode(result).shape == (20, 40, 3)

def test_frame_exposes_target_window_rect_and_rejects_invalid_rects() -> None:
    class Controller:
        def __init__(self, rect: tuple[float, float, float, float] | None) -> None:
            self.rect = rect

        def target_screen_rect(self) -> tuple[float, float, float, float] | None:
            return self.rect

    session = FakeSession(make_frame())
    session.controller = Controller((100.0, 60.0, 800.0, 600.0))
    result = live_frame.capture_live_frame(session, timeout_seconds=0)
    assert result["target"] == {"x": 100.0, "y": 60.0, "width": 800.0, "height": 600.0}

    session.controller = Controller((0.0, 0.0, 0.0, 600.0))
    assert live_frame.capture_live_frame(session, timeout_seconds=0)["target"] is None
    session.controller = Controller(None)
    assert live_frame.capture_live_frame(session, timeout_seconds=0)["target"] is None
