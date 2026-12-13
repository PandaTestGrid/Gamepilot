"""Bounded exact-input reuse of successful, generation-scoped static proofs."""
from __future__ import annotations

import numpy as np

from .scan_frame_pixels import pixel_digest

MAX_VERIFIED_GRAY_BYTES = 8 * 1024 * 1024
MAX_VERIFIED_GRAY_INPUTS = 8


class VerifiedStaticCache:
    """Snapshots, not caller array identity: writable aliases cannot stale proof."""

    def __init__(self) -> None:
        self._inputs: list[tuple[bytes, np.ndarray]] = []
        self.bytes = 0

    def contains(self, image: np.ndarray, digest: bytes) -> bool:
        return any(key == digest and saved.shape == image.shape and saved.dtype == image.dtype
                   and np.array_equal(saved, image) for key, saved in self._inputs)

    def remember(self, image: np.ndarray, digest: bytes) -> None:
        if image.nbytes > MAX_VERIFIED_GRAY_BYTES:
            return
        while self._inputs and (len(self._inputs) >= MAX_VERIFIED_GRAY_INPUTS
                                or self.bytes + image.nbytes > MAX_VERIFIED_GRAY_BYTES):
            _, removed = self._inputs.pop(0)
            self.bytes -= removed.nbytes
        saved = image.copy()
        saved.flags.writeable = False
        self._inputs.append((digest, saved))
        self.bytes += saved.nbytes


__all__ = ["VerifiedStaticCache", "pixel_digest"]
