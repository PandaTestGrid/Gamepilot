"""Canvas-wide first-capture localization; proposals never authorize writes."""

from __future__ import annotations

import cv2
import numpy as np

from .canvas import Canvas
from .registration import MATCH_THRESHOLD, Alignment, register


def localize_seed(canvas: Canvas, gray: np.ndarray, *, cancelled=None, diagnostic=None) -> Alignment | None:
    """Search globally before local verification: there is no previous capture pose.

    A bounded pyramid template pass supplies positions when a small capture has
    too few ORB descriptors. Every proposal still uses ordinary native overlap
    registration and its ambiguity/coverage/settings gates.
    """
    width, height = canvas.size
    left, top = canvas.origin
    old, seen = canvas.crop(left, top, width, height)
    old[~seen] = 0  # Unknown stored pixels cannot supply localization proposals.
    scale = min(1., 1600 / max(width, height))
    small = cv2.resize(old, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA) if scale < 1 else old
    frame = cv2.resize(gray, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA) if scale < 1 else gray
    accepted = []
    if min(frame.shape) >= 8 and all(frame.shape[i] <= small.shape[i] for i in (0, 1)):
        response = cv2.matchTemplate(small, frame, cv2.TM_CCOEFF_NORMED)
        response = np.nan_to_num(response, nan=-1., posinf=-1., neginf=-1.)
        for _ in range(6):
            if cancelled is not None and cancelled():
                return None
            _, score, _, (x, y) = cv2.minMaxLoc(response)
            if score < min(.3, MATCH_THRESHOLD.get()):
                break
            radius = max(2, round(4 * scale))
            response[max(0, y - radius):y + radius + 1, max(0, x - radius):x + radius + 1] = -1
            evidence = {}
            candidate = register(canvas, gray, (left + round(x / scale), top + round(y / scale)),
                                 cancelled=cancelled, diagnostic=evidence)
            if evidence.get("stage") == "ambiguous":
                if diagnostic is not None:
                    diagnostic.update(evidence)
                return None
            if candidate is not None:
                accepted.append((candidate, evidence))
    if not accepted:
        return register(canvas, gray, (left, top), cancelled=cancelled, diagnostic=diagnostic)
    accepted.sort(key=lambda item: item[0].score, reverse=True)
    best, evidence = accepted[0]
    if any(abs(other.score - best.score) < .02 and max(abs(other.x - best.x), abs(other.y - best.y)) > 3
           for other, _ in accepted[1:]):
        if diagnostic is not None:
            diagnostic["stage"] = "ambiguous"
        return None
    if diagnostic is not None:
        diagnostic.update(evidence, continuation="localized")
    return best
