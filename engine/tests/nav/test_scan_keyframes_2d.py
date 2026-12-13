"""Diagonal straight paths coalesce; turns, curves, loops and uncertain flow do not."""
from __future__ import annotations

import time

import numpy as np
import pytest

from gamepilot.nav import scan_keyframes
from gamepilot.nav.scan_frame_buffer import ScanFrame


def frames(count: int = 8) -> tuple[ScanFrame, ...]:
    rng = np.random.default_rng(4)
    return tuple(ScanFrame(i, time.time(), (448, 620), rng.integers(0, 255, (448, 620, 3), np.uint8)) for i in range(count))


@pytest.mark.parametrize("vector", [(1, 1), (-1, 1), (-1, -1), (1, -1), (2, .5)])
def test_all_diagonal_quadrants_accept_a_straight_prefix(monkeypatch: pytest.MonkeyPatch, vector: tuple[float, float]) -> None:
    monkeypatch.setattr(scan_keyframes.cv2, "phaseCorrelate", lambda *args: (vector, .95))
    assert scan_keyframes.candidate_offset(frames()) == 7


@pytest.mark.parametrize("vectors,expected", [
    ([(1, 1), (1, 1), (-1, 1)], 2),  # corner
    ([(1, 1), (1, 1), (-1, -1)], 2),  # reversal
    ([(1, 0), (1, .15), (1, .30), (1, .45)], 2),  # gradual curve
    ([(1, 0), (0, 1), (-1, 0), (0, -1)], 1),  # loop
])
def test_turn_curve_and_loop_retain_the_first_unsafe_bridge(
    monkeypatch: pytest.MonkeyPatch, vectors: list[tuple[float, float]], expected: int,
) -> None:
    iterator = iter(vectors)
    monkeypatch.setattr(scan_keyframes.cv2, "phaseCorrelate", lambda *args: (next(iterator), .95))
    assert scan_keyframes.candidate_offset(frames(len(vectors) + 1)) == expected


def test_low_confidence_and_nonfinite_flow_never_coalesce(monkeypatch: pytest.MonkeyPatch) -> None:
    for result in [((1, 1), .49), ((float("nan"), 1), .99), ((0, 0), .99)]:
        monkeypatch.setattr(scan_keyframes.cv2, "phaseCorrelate", lambda *args, result=result: result)
        assert scan_keyframes.candidate_offset(frames()) == 0


def test_unrelated_native_noise_is_not_a_straight_motion_proposal() -> None:
    assert scan_keyframes.candidate_offset(frames()) == 0


def test_actual_phase_flow_preserves_diagonal_trajectory() -> None:
    # A band-limited map avoids aliasing texture at the <=96px proposal scale.
    import cv2

    rng = np.random.default_rng(32)
    coarse = rng.integers(0, 255, (180, 240, 3), np.uint8)
    world = cv2.resize(coarse, (1200, 900), interpolation=cv2.INTER_LINEAR)
    trajectory = tuple(ScanFrame(i, time.time(), (448, 620), world[i * 4:i * 4 + 448, i * 6:i * 6 + 620].copy()) for i in range(8))
    assert scan_keyframes.candidate_offset(trajectory) >= 5
