"""Bounded native ROI FIFO. Producer never waits for registration or encoding."""
from __future__ import annotations

import logging
import threading
import time
from collections import deque
from dataclasses import dataclass
from functools import cached_property
from typing import Any

import numpy as np

from .roi import Roi, crop_roi
from .scan_frame_pixels import NativePixelPool, pixel_digest
from .scan_frame_thumbnail import thumbnail

LOGGER = logging.getLogger(__name__)
MAX_BUFFER_FRAMES = 8
MAX_BUFFER_BYTES = 128 * 1024 * 1024
MAX_STATIC_CHANNEL_DELTA = 2


@dataclass(frozen=True)
class ScanFrame:
    index: int
    ts: float
    source_shape: tuple[int, int]
    crop: np.ndarray | None

    @cached_property
    def thumbnail(self) -> np.ndarray:
        assert self.crop is not None
        result = thumbnail(self.crop)
        result.flags.writeable = False
        return result


class NativeScanFrameBuffer:
    def __init__(self, roi: Roi, *, max_frames: int = MAX_BUFFER_FRAMES, max_bytes: int = MAX_BUFFER_BYTES,
                 sample_interval: float = 0.0) -> None:
        self.roi = roi
        self.sample_interval = max(0.0, sample_interval)
        self._last_sampled_at = float("-inf")
        self.max_frames = max(1, max_frames)
        self.max_bytes = max(1, max_bytes)
        self._lock = threading.Lock()
        self._queue: deque[ScanFrame] = deque()
        self._pixels = NativePixelPool()
        self._dropped = 0
        self._gaps = 0
        self._closed = False
        self._last_index: int | None = None
        self._last_arrived: float | None = None
        self._last_crop: np.ndarray | None = None
        self._coalesced = 0
        self._last_shape: tuple[int, int] | None = None

    def offer(self, frame: Any) -> None:
        # Copy outside the queue lock; stop/status/consumer never waits for pixels.
        with self._lock:
            if self._closed or (self._last_index is not None and frame.index <= self._last_index):
                return
            now = time.monotonic()
            # Keep source liveness even when rate-limiting before any pixel work.
            self._last_arrived = now
            if now - self._last_sampled_at < self.sample_interval:
                self._last_index = frame.index
                return
            self._last_sampled_at = now
        crop = crop_roi(frame.image, self.roi)
        with self._lock:
            previous = self._last_crop
        duplicate = False
        if (crop is not None and previous is not None and frame.image.shape[:2] == self._last_shape
                and crop.shape == previous.shape):
            duplicate = np.array_equal(crop, previous)
            if not duplicate:
                # Native per-channel bound, not a thumbnail/mean-error test.
                # Compare to the fixed last ADMITTED crop: never let accepted
                # codec jitter accumulate into an invisible scrolling baseline.
                duplicate = bool(np.max(np.abs(crop.astype(np.int16) - previous.astype(np.int16)))
                                 <= MAX_STATIC_CHANNEL_DELTA)
        if duplicate:
            with self._lock:
                if not self._closed and self._last_crop is previous and (self._last_index is None or frame.index > self._last_index):
                    self._last_index = frame.index
                    self._last_arrived = time.monotonic()
                    self._coalesced += 1
                    return
        crop = None if crop is None else crop.copy()
        if crop is not None:
            crop.flags.writeable = False
        digest = None if crop is None else pixel_digest(crop)
        with self._lock:
            if self._closed or (self._last_index is not None and frame.index <= self._last_index):
                return
            # Nonadjacent exact repeats keep every FIFO entry/bridge, but share
            # one immutable native allocation. Hashes alone never prove equality.
            if crop is not None and crop.nbytes > self.max_bytes:
                # An individually oversized frame cannot fit even an empty queue.
                # Do not destroy usable bridges for a frame we cannot retain.
                self._dropped += 1
                self._gaps += 1
                self._last_index = frame.index
                self._last_arrived = time.monotonic()
                return
            evicted = 0
            while True:
                shared = None if crop is None else self._pixels.find(digest, crop)
                size = 0 if crop is None or shared is not None else crop.nbytes
                if len(self._queue) < self.max_frames and self._pixels.bytes + size <= self.max_bytes:
                    break
                oldest = self._queue.popleft()
                if oldest.crop is not None:
                    self._pixels.release(oldest.crop)
                evicted += 1
            if evicted:
                # This is an explicit capture gap, NOT visual coalescing. Retain
                # recent chronological intermediates; the consumer must verify
                # native overlap after the gap before placing any pixels.
                self._dropped += evicted
                self._gaps += 1
                LOGGER.debug("nav scan rolling buffer gap: evicted=%s incomingIndex=%s", evicted, frame.index)
            if shared is not None:
                crop = shared
            if crop is not None:
                self._pixels.retain(digest, crop)
            self._last_index = frame.index
            self._last_crop = crop
            self._last_shape = frame.image.shape[:2]
            self._last_arrived = time.monotonic()
            self._queue.append(ScanFrame(frame.index, frame.ts, frame.image.shape[:2], crop))

    def pop(self) -> ScanFrame | None:
        with self._lock:
            if not self._queue:
                return None
            frame = self._queue.popleft()
            if frame.crop is not None:
                self._pixels.release(frame.crop)
            return frame

    def candidates(self, limit: int = 6) -> tuple[ScanFrame, ...]:
        with self._lock:
            return tuple(list(self._queue)[:limit])

    def acknowledge(self, index: int) -> int:
        """Discard only a prefix whose endpoint was accepted by the stitcher."""
        with self._lock:
            count = 0
            while self._queue and self._queue[0].index <= index:
                frame = self._queue.popleft()
                if frame.crop is not None:
                    self._pixels.release(frame.crop)
                count += 1
            self._coalesced += max(0, count - 1)
            return count

    @property
    def gaps(self) -> int:
        """Admission-pressure events; unlike coalescing these have no visual proof."""
        with self._lock:
            return self._gaps

    @property
    def coalesced(self) -> int:
        with self._lock:
            return self._coalesced

    @property
    def last_arrived(self) -> float | None:
        with self._lock:
            return self._last_arrived

    def clear(self) -> None:
        with self._lock:
            self._queue.clear()
            self._pixels.clear()
            self._last_crop = None
            self._last_shape = None

    def close(self) -> None:
        with self._lock:
            self._closed = True
            self._last_crop = None
            self._queue.clear()
            self._pixels.clear()

    def snapshot(self) -> dict[str, int | bool]:
        with self._lock:
            return {"frames": len(self._queue), "bytes": self._pixels.bytes, "dropped": self._dropped, "gaps": self._gaps, "overflow": False}
