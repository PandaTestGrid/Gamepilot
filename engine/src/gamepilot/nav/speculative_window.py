"""Bound speculative work after failures without altering FIFO bridge ownership."""
from __future__ import annotations


class SpeculativeWindow:
    def __init__(self, maximum: int) -> None:
        self.maximum = maximum
        self.limit = maximum
        self.epoch: int | None = None

    def attempts(self, proposed: int, epoch: int) -> tuple[int, ...]:
        if epoch != self.epoch:
            self.epoch = epoch
            self.limit = self.maximum
        offset = min(proposed, self.limit)
        if offset < 1:
            return ()
        if offset <= 2:
            return (offset,)
        return tuple(dict.fromkeys((offset, offset // 2)))

    def rejected(self, attempt: int) -> None:
        # Two failures at g and g/2 produce a final g/4 window. Single
        # failures followed by success recover from that successful bridge.
        self.limit = max(1, min(self.limit, attempt // 2))

    def accepted(self, attempt: int) -> None:
        # Additive recovery avoids repeatedly doubling into the failed gap.
        self.limit = min(self.maximum, attempt + 1)
