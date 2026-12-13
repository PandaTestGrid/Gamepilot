"""Conservative consumer-only keyframe proposals; native verification decides placement."""
from __future__ import annotations

import math

import numpy as np

from .phase_measurement import phase_correlate
from .scan_frame_buffer import ScanFrame
from .scan_frame_thumbnail import cv2 as cv2  # Compatibility for phase backend instrumentation.
from .scan_frame_thumbnail import thumbnail as _thumbnail

MAX_CANDIDATES = 32
MIN_RESPONSE = .5
MAX_TURN_RADIANS = math.radians(12)
MAX_LATERAL_NATIVE = 2.0


def _straight_prefix(vectors: list[tuple[float, float]], tolerance: tuple[float, float]) -> bool:
    """Both direction and cumulative path must fit the endpoint's straight envelope."""
    points = np.vstack((np.zeros(2), np.cumsum(vectors, axis=0)))
    endpoint = points[-1]
    length = float(np.linalg.norm(endpoint))
    if length < .25:
        return False
    direction = endpoint / length
    moves = np.asarray(vectors)
    lengths = np.linalg.norm(moves, axis=1)
    projection = moves @ direction
    # Dot forbids reversals; cross forbids turns, including diagonal L-shaped paths.
    cross = np.abs(moves[:, 0] * direction[1] - moves[:, 1] * direction[0])
    initial = moves[0] / lengths[0]
    initial_cross = np.abs(moves[:, 0] * initial[1] - moves[:, 1] * initial[0])
    # Subpixel phase estimates have bounded transverse measurement uncertainty.
    # Do not amplify a <1px vector's tiny centroid error into a hard angular turn;
    # cumulative path deviation below still enforces the native spatial limit.
    angular_uncertainty = .08
    if np.any(initial_cross > lengths * math.sin(MAX_TURN_RADIANS) + angular_uncertainty):
        return False
    if np.any(projection <= 0) or np.any(cross > lengths * math.sin(MAX_TURN_RADIANS) + angular_uncertainty):
        return False
    lateral = np.abs(points[:, 0] * direction[1] - points[:, 1] * direction[0])
    if np.any(lateral > max(tolerance)):
        return False
    lower, upper = np.minimum(0, endpoint), np.maximum(0, endpoint)
    # Earlier bridge positions may not overshoot either endpoint axis (loops/curves).
    return bool(np.all(points >= lower - tolerance) and np.all(points <= upper + tolerance))


def candidate_offset(frames: tuple[ScanFrame, ...], *, reference: np.ndarray | None = None) -> int:
    """Propose a straight 2-D prefix; unknown motion retains its native bridge.

    Phase flow only controls retention. Successful native speculative placement
    remains mandatory before the buffer can discard the proposed prefix.
    """
    if len(frames) < 2 or any(item.crop is None for item in frames):
        return 0
    first = frames[0].crop
    previous = frames[0].thumbnail
    tolerance = (max(.35, MAX_LATERAL_NATIVE * previous.shape[1] / first.shape[1]),
                 max(.35, MAX_LATERAL_NATIVE * previous.shape[0] / first.shape[0]))
    vectors: list[tuple[float, float]] = []
    if reference is not None:
        if reference.shape != first.shape:
            return 0
        if not np.array_equal(reference, first):
            anchor = _thumbnail(reference)
            (dx, dy), response = phase_correlate(anchor, previous)
            distance = math.hypot(dx, dy)
            if (not np.isfinite((dx, dy, response)).all() or response < MIN_RESPONSE
                    or distance < .25 or distance > min(previous.shape) * .25):
                return 0
            # Include the previously unchecked accepted-reference -> queue-head
            # bridge, so a turn immediately before the queue cannot be erased.
            vectors.append((dx, dy))
    safe = 0
    for offset, frame in enumerate(frames[1:], start=1):
        current = frame.thumbnail
        if current.shape != previous.shape or frame.source_shape != frames[0].source_shape:
            return safe
        if np.array_equal(current, previous):
            # Thumbnail equality cannot establish native equality; producer handles exact repeats.
            return safe
        (dx, dy), response = phase_correlate(previous, current)
        previous = current
        if not np.isfinite((dx, dy, response)).all() or response < MIN_RESPONSE:
            return safe
        distance = math.hypot(dx, dy)
        if distance < .25 or distance > min(current.shape) * .25:
            return safe
        vectors.append((dx, dy))
        if not _straight_prefix(vectors, tolerance):
            return safe
        safe = offset
    return safe
