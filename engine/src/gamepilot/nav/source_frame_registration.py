"""Registration evidence from one immutable native source, not a rendered mosaic."""
from __future__ import annotations

from collections.abc import Callable

import numpy as np

from .canvas import Canvas
from .registration import Alignment, register


def register_source_frame(reference: np.ndarray, gray: np.ndarray,
                          position: tuple[int, int], predicted: tuple[int, int],
                          *, cancelled: Callable[[], bool] | None = None) -> tuple[Alignment | None, dict]:
    """Reuse the exact same candidate/verification rules on native source pixels.

    This is not permission to paste an arbitrary foreground or override competing
    motion. It only avoids comparing a new screenshot with first-writer seams.
    The caller still owns ambiguity, native overlap and placement checks.
    """
    source = Canvas()
    source.place(reference, position)
    diagnostic: dict = {}
    alignment = register(source, gray, predicted, cancelled=cancelled, diagnostic=diagnostic)
    return alignment, diagnostic
