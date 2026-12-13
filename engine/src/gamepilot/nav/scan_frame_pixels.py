"""Exact immutable native-pixel sharing; no visual approximation or frame skipping."""
from __future__ import annotations

import hashlib

import numpy as np


def pixel_digest(image: np.ndarray) -> bytes:
    """Index candidates only: every match still requires full native equality."""
    return hashlib.blake2b(memoryview(image).cast("B"), digest_size=16).digest()


class NativePixelPool:
    """Queue-owned allocations. Caller serializes access with the queue lock."""

    def __init__(self) -> None:
        self._buckets: dict[bytes, list[np.ndarray]] = {}
        self._references: dict[int, tuple[bytes, int]] = {}
        self.bytes = 0

    def find(self, digest: bytes, image: np.ndarray) -> np.ndarray | None:
        for candidate in self._buckets.get(digest, ()):
            if candidate.shape == image.shape and candidate.dtype == image.dtype and np.array_equal(candidate, image):
                return candidate
        return None

    def retain(self, digest: bytes, image: np.ndarray) -> None:
        previous = self._references.get(id(image))
        if previous is None:
            self._buckets.setdefault(digest, []).append(image)
            self._references[id(image)] = (digest, 1)
            self.bytes += image.nbytes
        else:
            self._references[id(image)] = (digest, previous[1] + 1)

    def release(self, image: np.ndarray) -> None:
        digest, count = self._references[id(image)]
        if count > 1:
            self._references[id(image)] = (digest, count - 1)
            return
        del self._references[id(image)]
        bucket = self._buckets[digest]
        bucket[:] = [candidate for candidate in bucket if candidate is not image]
        if not bucket:
            del self._buckets[digest]
        self.bytes -= image.nbytes

    def clear(self) -> None:
        self._buckets.clear()
        self._references.clear()
        self.bytes = 0
