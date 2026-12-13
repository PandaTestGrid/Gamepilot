"""后台采集线程与快照；拼接算法在 stitcher.py，存储由 RPC 层编排。"""

from __future__ import annotations

import logging
import sys
import threading
import time
import uuid
from collections.abc import Callable
from concurrent.futures import Future
from typing import Any

import numpy as np

from . import (
    canvas_sources,
    exact_native,
    global_relocalization,
    launcher_deformation,
    moving_content_overlap,
    native_phase,
    observable_content,
    overlap_verification_cache,
    phase_measurement,
    photometric_overlap,
    prepared_verify,
    registration_proposals,
    scan_frame_buffer,
    scan_frame_pixels,
    scan_frame_thumbnail,
    scan_keyframes,
    scroll_deformation,
    source_frame_registration,
    source_pose,
    source_reference_pose,
    speculative_window,
    static_alignment,
    static_verification_pool,
    verified_static_cache,
)
from .roi import Roi, crop_roi
from .scan_diagnostics import ScanDiagnostics
from .scan_frame_buffer import NativeScanFrameBuffer
from .scan_keyframes import MAX_CANDIDATES, candidate_offset
from .scan_preview import encode_scan_preview
from .speculative_window import SpeculativeWindow
from .static_verification_pool import VerificationPool
from .stitcher import ERROR_UNALIGNED, MAX_FAILURES, Stitcher

# Preserve map detail in the live viewport; this never changes native saved pixels.
PREVIEW_MAX_SIDE = 2560
POLL_INTERVAL = 0.05
PROCESS_INTERVAL = 0.5  # Screenshot stitching samples at most two frames per second.
MIN_FINAL_SIDE = 64
SOURCE_STALE_SECONDS = 3.0
LOGGER = logging.getLogger(__name__)


class ScanSession:
    def __init__(self, session: Any, roi: Roi, *, device_id: str = "", project_id: str = "default", poll_interval: float = POLL_INTERVAL,
                 wait_for_display: bool = False) -> None:
        self.scan_id = uuid.uuid4().hex
        self.device_id = device_id
        self.project_id = project_id
        self.roi = roi
        self._session = session
        self._poll_interval = poll_interval
        self._wait_for_display = wait_for_display
        self._displayed_placed = 0
        self._frame_buffer = NativeScanFrameBuffer(roi, max_frames=1, sample_interval=PROCESS_INTERVAL) if hasattr(session, "frame_subscribers") else None
        self._unsubscribe: Callable[[], None] | None = None
        self._verification_pool = VerificationPool()
        self._stitcher = Stitcher(verification_runner=self._verification_pool.run)
        self._diagnostics = ScanDiagnostics(self.scan_id, project_id, failure_threshold=MAX_FAILURES,
                                            pipeline_modules=(sys.modules[__name__], global_relocalization, scan_frame_buffer, scan_keyframes,
                                                              registration_proposals, source_pose, source_reference_pose, source_frame_registration, canvas_sources,
                                                              exact_native, launcher_deformation, moving_content_overlap, native_phase, observable_content, speculative_window,
                                                              phase_measurement, photometric_overlap, overlap_verification_cache, static_alignment, prepared_verify,
                                                              static_verification_pool, scan_frame_pixels,
                                                               scan_frame_thumbnail, scroll_deformation,
                                                               verified_static_cache))
        self._lock = threading.Lock()
        self._work_lock = threading.Lock()
        # stop/save/cancel 共用，避免并发保存同一会话。
        self.operation_lock = threading.Lock()
        self.saved_map_id: str | None = None
        self.save_future: Future[dict[str, Any]] | None = None
        self._stop = threading.Event()
        self._thread = threading.Thread(target=self._run, name=f"nav-scan-{self.scan_id[:8]}", daemon=True)
        self._started_at = time.monotonic()
        self._active = True
        self._paused = False
        self._epoch = 0
        self._probe_window = SpeculativeWindow(MAX_CANDIDATES - 1)
        self._reset_prediction_pending = False
        self._subscription_lock = threading.Lock()
        self._state = "waiting"
        self._last_index: int | None = None
        self._last_processed_at = 0.0
        self._last_new_at = self._started_at
        self._frame_seen = False
        self._source_state = "waiting"
        self._source_error: str | None = None
        self._last_outcome = "waiting-frame"
        self._processing_ms = 0.0
        self._registration_ms = 0.0
        self._selector_ms = 0.0
        self._publication_ms = 0.0
        self._last_pipeline_log = float("-inf")
        self._paused_at: float | None = None
        self._last_unindexed_image: Any = None
        self._source_size: tuple[int, int] | None = None
        self._error: str | None = None
        self._counts = {"unchanged": 0, "unaligned": 0, "skipped": 0}
        # Immutable full-resolution image corresponding to _published, never the
        # stitcher's mutable in-flight canvas. Stop can retain it without work_lock.
        self._published_image: np.ndarray | None = None
        self._published_coverage: np.ndarray | None = None
        self.base_map_id: str | None = None
        self._preview_cache: tuple[tuple[int, int, int], str, int, int] | None = None
        self._published: dict[str, Any] = {
            "frames": 0, "placed": 0, "unchanged": 0, "unaligned": 0, "skipped": 0,
            "width": 0, "height": 0, "preview": None, "previewWidth": 0, "previewHeight": 0,
            "originX": 0, "originY": 0, "frameRect": None,
            "error": None, "lastOutcome": "waiting-frame", "processingMs": 0.0,
            "registrationMs": 0.0, "publicationMs": 0.0,
        }

    def seed(self, map_id: str, image: np.ndarray, coverage: np.ndarray) -> None:
        """Called before start; placed stays zero so seed preview cannot block capture."""
        self._stitcher.seed(image, coverage)
        self.base_map_id = map_id
        self._publish()

    def saved_coverage(self) -> np.ndarray | None:
        """Mask from the same atomic publication returned by stop(), never in-flight."""
        with self._lock:
            return self._published_coverage

    @property
    def is_active(self) -> bool:
        with self._lock:
            return self._active

    def _subscribe_frames(self) -> None:
        if self._frame_buffer is not None and self._unsubscribe is None:
            self._unsubscribe = self._session.frame_subscribers.subscribe(self._frame_buffer.offer)
            latest = getattr(self._session, "_latest_frame", None)
            if latest is not None:
                self._frame_buffer.offer(latest)

    def _release_frames(self) -> None:
        unsubscribe = self._unsubscribe
        self._unsubscribe = None
        if unsubscribe is not None:
            unsubscribe()
        if self._frame_buffer is not None:
            self._frame_buffer.close()

    def start(self) -> None:
        self._subscribe_frames()
        self._thread.start()

    def set_paused(self, paused: bool) -> dict[str, Any]:
        # Never queue control behind matching/encoding, even with rapid toggles.
        with self._subscription_lock:
            with self._lock:
                if not self._active or self._stop.is_set():
                    raise ValueError("采集已停止，不能暂停或恢复")
                changed = self._paused != paused
                if changed:
                    self._epoch += 1
                now = time.monotonic()
                if self._paused and not paused:
                    self._reset_prediction_pending = True
                    self._last_processed_at = 0.0
                    self._last_new_at += now - (self._paused_at if self._paused_at is not None else now)
                    self._paused_at = None
                elif paused and not self._paused:
                    self._paused_at = now
                self._paused = paused
                self._state = "paused" if paused else ("capturing" if self._published["frames"] else "waiting")
            if changed and self._frame_buffer is not None:
                self._release_frames()
                if not paused and not self._stop.is_set():
                    self._frame_buffer = NativeScanFrameBuffer(self.roi, max_frames=self._frame_buffer.max_frames,
                                                               max_bytes=self._frame_buffer.max_bytes, sample_interval=PROCESS_INTERVAL)
                    # No seed copy on RPC threads; the next production frame enters FIFO.
                    self._unsubscribe = self._session.frame_subscribers.subscribe(self._frame_buffer.offer)
        return self.snapshot()

    def _publish(self, epoch: int | None = None) -> None:
        """Consumer owns work_lock; expensive encoding never holds the status lock."""
        if epoch is None:
            epoch = self._epoch
        publication_started = time.perf_counter()
        width, height = self._stitcher.size
        origin_x, origin_y = self._stitcher.origin
        frame_rect = self._stitcher.frame_rect
        placed = self._stitcher.placed
        # Relocalizing inside known coverage moves the frame, not the image.
        key = (self._stitcher.content_revision, width, height)
        cached = self._preview_cache
        image = self._published_image
        coverage = self._published_coverage
        preview, preview_width, preview_height = None, 0, 0
        if width and height:
            if cached is None or cached[0] != key:
                image = self._stitcher.image()
                coverage = self._stitcher.coverage()
                assert image is not None and coverage is not None
                # Only the display preview has alpha; stop/save retain the original BGR image.
                preview, preview_width, preview_height = encode_scan_preview(image, coverage, PREVIEW_MAX_SIDE)
                cached = (key, preview, preview_width, preview_height)
            else:
                preview, preview_width, preview_height = cached[1:]
        self._publication_ms = round((time.perf_counter() - publication_started) * 1000, 2)
        published = {
            "frames": self._stitcher.frames, "placed": placed, **self._counts,
            "width": int(width), "height": int(height), "preview": preview,
            "originX": int(origin_x), "originY": int(origin_y),
            "frameRect": None if frame_rect is None else dict(zip(("x", "y", "width", "height"), frame_rect, strict=True)),
            "previewWidth": int(preview_width), "previewHeight": int(preview_height),
            # Alignment misses are recoverable while capture remains active. Keep the
            # diagnostic on the stitcher, but do not surface it as a fatal operation
            # error that makes a horizontal gesture look like a stopped scan.
            "error": (None if self._active and self._stitcher.error == ERROR_UNALIGNED
                       else self._stitcher.error), "lastOutcome": self._last_outcome,
            "processingMs": self._processing_ms,
            "registrationMs": self._registration_ms, "publicationMs": self._publication_ms,
        }
        with self._lock:
            if self._stop.is_set() or self._paused or epoch != self._epoch:
                return  # A cancelled epoch must never publish/cache, even after resume.
            self._preview_cache = cached
            self._published_image = image
            self._published_coverage = coverage
            self._published = published

    def _log_pipeline(self) -> None:
        now = time.monotonic()
        if now - self._last_pipeline_log < 5:
            return
        self._last_pipeline_log = now
        buffer = self._frame_buffer.snapshot() if self._frame_buffer is not None else {}
        LOGGER.info("nav scan pipeline scan=%s frames=%s placed=%s bufferFrames=%s bufferBytes=%s coalesced=%s dropped=%s selectorMs=%.2f registrationMs=%.2f publicationMs=%.2f processingMs=%.2f lastIndex=%s stage=%s",
                    self.scan_id, self._stitcher.frames, self._stitcher.placed, buffer.get("frames", 0), buffer.get("bytes", 0),
                    self._frame_buffer.coalesced if self._frame_buffer is not None else 0, buffer.get("dropped", 0),
                    self._selector_ms, self._registration_ms, self._publication_ms, self._processing_ms,
                    self._last_index, self._stitcher.last_diagnostic.get("stage"))

    def set_min_overlap(self, value: float) -> None:
        if type(value) not in (int, float) or not .1 <= value <= .9:
            raise ValueError("最小重叠必须在 10%～90% 之间")
        with self._lock:
            self._stitcher.min_overlap = float(value)

    def set_match_threshold(self, value: float) -> None:
        if type(value) not in (int, float) or not .3 <= value <= .9:
            raise ValueError("匹配阈值必须在 0.30～0.90 之间")
        with self._lock:
            self._stitcher.match_threshold = float(value)

    def acknowledge_display(self, placed: int) -> None:
        """Only the currently published preview can release the next frame."""
        with self._lock:
            if type(placed) is not int or placed < 0 or placed > self._published["placed"]:
                raise ValueError("无效的预览展示序号")
            self._displayed_placed = max(self._displayed_placed, placed)

    def snapshot(self) -> dict[str, Any]:
        """Return the last atomically published frame, never touch a working stitcher."""
        buffer = self._frame_buffer.snapshot() if self._frame_buffer is not None else None
        with self._lock:
            return {
                **self._published,
                **({"bufferFrames": buffer["frames"], "bufferBytes": buffer["bytes"], "bufferDropped": buffer["dropped"], "bufferGaps": buffer["gaps"], "bufferCoalesced": self._frame_buffer.coalesced} if buffer is not None else {}),
                "frameRect": None if self._published["frameRect"] is None else dict(self._published["frameRect"]),
                "scanId": self.scan_id, "active": self._active, "paused": self._paused, "state": self._state,
                "elapsedMs": int((time.monotonic() - self._started_at) * 1000),
                "error": self._error or self._published["error"],
                "sourceState": self._source_state, "sourceError": self._source_error,
                "sourceFrameIndex": self._last_index,
                "frameAgeMs": int(max(0, (self._paused_at if self._paused_at is not None else time.monotonic()) - self._last_new_at) * 1000) if self._frame_seen else None,
            }

    def stop(self) -> np.ndarray | None:
        """Freeze the last complete publication, without joining an in-flight feed."""
        self._halt()
        with self._lock:
            return self._published_image

    def cancel(self) -> None:
        self._halt()

    def _halt(self) -> None:
        with self._lock:
            self._stop.set()
            self._active = False
            self._paused = False
            if self._state not in ("error", "limit", "disconnected", "buffer-overflow"):
                self._state = "stopped"
        self._release_frames()
        self._verification_pool.close_nonblocking()

    def _run(self) -> None:
        try:
            while not self._stop.is_set():
                if self._frame_buffer is not None:
                    if self._consume_once():
                        continue  # Drain FIFO without artificial frame-skipping delays.
                elif time.monotonic() - self._last_processed_at >= PROCESS_INTERVAL and self._consume_once():
                    self._last_processed_at = time.monotonic()
                self._stop.wait(min(self._poll_interval, .005) if self._frame_buffer is not None else self._poll_interval)
        except Exception as error:
            LOGGER.exception("nav scan capture failed scan=%s frame=%s", self.scan_id, self._last_index)
            with self._lock:
                if not self._stop.is_set():
                    self._error = f"采集异常：{error}"
                    self._state = "error"
        finally:
            self._release_frames()
            self._verification_pool.close_nonblocking()
            with self._lock:
                self._active = False
                self._paused = False
                if self._state not in ("error", "limit", "disconnected", "buffer-overflow"):
                    self._state = "stopped"

    def _consume_once(self) -> bool:
        # Single stitcher owner; pause waits for this unit before acknowledging.
        with self._work_lock:
            return self._consume_locked()

    def _consume_locked(self) -> bool:
        with self._lock:
            if self._stop.is_set():
                return False
            source_stop = getattr(self._session, "_stop", None)
            if source_stop is not None and source_stop.is_set():
                self._source_state, self._source_error = "disconnected", "设备已断开，已有拼接图可保存"
                self._state, self._active = "disconnected", False
                self._stop.set()
                return False
            if self._paused:
                return False
            if self._wait_for_display and self._displayed_placed < self._published["placed"]:
                self._state = "waiting-display"
                return False
            epoch = self._epoch
            def cancelled() -> bool:
                return self._stop.is_set() or epoch != self._epoch
            if self._reset_prediction_pending:
                self._stitcher.reset_prediction()  # Single consumer owns all stitcher mutation.
                self._reset_prediction_pending = False
            buffer_owner = self._frame_buffer
            now = time.monotonic()
            capture_error = getattr(self._session, "capture_error", None)
            if capture_error:
                self._source_state, self._source_error = "error", str(capture_error)
                return False
            queued = None
            if self._frame_buffer is not None:
                # Keep a short recent FIFO for realtime capture. Pressure may
                # skip old pending samples; every chosen endpoint still has to
                # prove native overlap before it may change the canvas.
                candidates = self._frame_buffer.candidates(MAX_CANDIDATES)
                queued = candidates[0] if candidates else None
                image = None if queued is None else queued.crop
                index = None if queued is None else queued.index
                # FIFO age is processing backlog, not a stale capture source.
                changed = queued is not None
            else:
                frame = getattr(self._session, "_latest_frame", None)
                # Legacy/fake sources retain their latest-frame compatibility.
                image = getattr(frame, "image", None) if hasattr(self._session, "_latest_frame") else getattr(self._session, "last_frame", None)
                raw_index = getattr(frame, "index", None) if frame is not None else getattr(self._session, "index", None)
                index = raw_index if type(raw_index) is int and raw_index >= 0 else None
                changed = image is not None and (
                    index != self._last_index if index is not None else image is not self._last_unindexed_image
                )
                timestamp = getattr(frame, "ts", None)
                if type(timestamp) in (int, float) and time.time() - timestamp > SOURCE_STALE_SECONDS:
                    changed = False
            if self._frame_buffer is not None and self._frame_buffer.last_arrived is not None:
                self._last_new_at = self._frame_buffer.last_arrived
                self._frame_seen = True
            if not changed:
                stale = now - self._last_new_at > SOURCE_STALE_SECONDS
                self._source_state = "stale" if stale else "waiting"
                self._source_error = "超过 3 秒未收到新画面" if stale else None
                self._state = "waiting"
                return False
            self._source_state, self._source_error = "connected", None
            if self._frame_buffer is None:
                self._last_new_at = now
            self._frame_seen = True
            self._last_unindexed_image = image
            source_size = queued.source_shape if queued is not None else image.shape[:2]
            if self._source_size is not None and source_size != self._source_size:
                self._error = "设备画面分辨率变化，已停止采集；请保存已有地图或取消后重新采集"
                self._state = "error"
                self._active = False
                self._stop.set()
                return False
            self._source_size = source_size
            self._last_index = index
            self._state = "matching"
        crop = queued.crop if queued is not None else crop_roi(image, self.roi)
        if crop is None:
            if cancelled():
                return False
            if queued is not None:
                buffer_owner.acknowledge(index)
            self._counts["skipped"] += 1
            self._last_outcome = "skipped"
            self._publish(epoch)
            return True
        began = time.perf_counter()
        reference = self._stitcher.last_reference
        outcome = None
        registration_seconds = 0.0
        self._selector_ms = 0.0
        if queued is not None and self._stitcher.frames:
            selector_started = time.perf_counter()
            offset = candidate_offset(candidates, reference=reference)
            self._selector_ms = round((time.perf_counter() - selector_started) * 1000, 2)
            # At most two failed speculative matches, then retain the oldest bridge.
            for attempt in self._probe_window.attempts(offset, epoch):
                if attempt < 1:
                    continue
                candidate = candidates[attempt]
                registration_started = time.perf_counter()
                probe = self._stitcher.feed(candidate.crop, cancelled=cancelled, speculative=True)
                registration_seconds += time.perf_counter() - registration_started
                if cancelled():
                    return False
                if probe.value in ("placed", "unchanged"):
                    self._probe_window.accepted(attempt)
                    outcome, crop, index = probe, candidate.crop, candidate.index
                    with self._lock:
                        self._last_index = index
                    break
                self._probe_window.rejected(attempt)
        if outcome is None:
            registration_started = time.perf_counter()
            outcome = self._stitcher.feed(crop, cancelled=cancelled)
            registration_seconds += time.perf_counter() - registration_started
        self._registration_ms = round(registration_seconds * 1000, 2)
        if cancelled():
            return False
        if queued is not None:
            buffer_owner.acknowledge(index)
        self._processing_ms = round((time.perf_counter() - began) * 1000, 2)
        self._last_outcome = outcome.value
        self._diagnostics.observe(outcome, reference, crop, {
            "deviceId": self.device_id, "roi": self.roi, "frameIndex": index,
            "position": self._stitcher.frame_rect, "processingMs": self._processing_ms,
            "diagnostic": self._stitcher.last_diagnostic,
        })
        if outcome.value in self._counts:
            self._counts[outcome.value] += 1
        self._publish(epoch)
        self._log_pipeline()
        with self._lock:
            if cancelled():
                return False
            self._state = "capturing"
            if self._stitcher.full:
                self._state = "limit"
                self._active = False
                self._stop.set()
        return True


__all__ = ["MIN_FINAL_SIDE", "ScanSession"]
