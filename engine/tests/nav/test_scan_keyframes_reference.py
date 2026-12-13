"""Retention guard must include the last accepted frame -> current queue bridge."""
from __future__ import annotations

import time

import numpy as np
import pytest

from gamepilot.nav import scan_keyframes
from gamepilot.nav.scan_frame_buffer import ScanFrame


def inputs() -> tuple[np.ndarray, tuple[ScanFrame, ...]]:
    rng = np.random.default_rng(79)
    images = [rng.integers(0, 255, (448, 620, 3), np.uint8) for _ in range(4)]
    return images[0], tuple(ScanFrame(i + 1, time.time(), (448, 620), image) for i, image in enumerate(images[1:]))


def test_reference_horizontal_then_queue_vertical_retains_head(monkeypatch: pytest.MonkeyPatch) -> None:
    reference, frames = inputs()
    vectors = iter([((1, 0), .95), ((0, 1), .95), ((0, 1), .95)])
    monkeypatch.setattr(scan_keyframes.cv2, "phaseCorrelate", lambda *args: next(vectors))
    assert scan_keyframes.candidate_offset(frames, reference=reference) == 0


def test_native_exact_reference_equal_to_queue_head_needs_no_extra_phase(monkeypatch: pytest.MonkeyPatch) -> None:
    _, frames = inputs()
    calls = []

    def phase(*args):
        calls.append(1)
        return (1, 1), .95

    monkeypatch.setattr(scan_keyframes.cv2, "phaseCorrelate", phase)
    assert scan_keyframes.candidate_offset(frames, reference=frames[0].crop.copy()) == 2
    assert len(calls) == 2


@pytest.mark.parametrize("flow", [((1, 1), .49), ((float("nan"), 1), .99), ((0, 0), .99), ((100, 100), .99)])
def test_unknown_reference_bridge_never_skips_head(monkeypatch: pytest.MonkeyPatch, flow) -> None:
    reference, frames = inputs()
    monkeypatch.setattr(scan_keyframes.cv2, "phaseCorrelate", lambda *args: flow)
    assert scan_keyframes.candidate_offset(frames, reference=reference) == 0


def test_reference_shape_change_is_conservative() -> None:
    reference, frames = inputs()
    assert scan_keyframes.candidate_offset(frames, reference=reference[:-1]) == 0


def test_subpixel_phase_centroid_noise_preserves_straight_reference_bridge(monkeypatch: pytest.MonkeyPatch) -> None:
    reference, frames = inputs()
    # Exact measurements from the seed947 native diagonal fixture at indices
    # 12->13 and 13->14. Their angular difference exceeds 12deg solely because
    # each motion is <1 thumbnail pixel; native motion is a constant (4,3).
    vectors = iter([((-.605607, -.443832), .9533), ((-.675441, -.271391), .9746), ((-.597718, -.393419), .9914)])
    monkeypatch.setattr(scan_keyframes.cv2, "phaseCorrelate", lambda *args: next(vectors))
    assert scan_keyframes.candidate_offset(frames, reference=reference) == 2


def test_real_native_phase_at_seed947_index12_keeps_a_straight_prefix() -> None:
    import cv2

    rng = np.random.default_rng(947)
    scene = cv2.resize(rng.integers(0, 255, (337, 455, 3), np.uint8), (1816, 1345))

    def crop(index: int) -> np.ndarray:
        return scene[3 * index:3 * index + 448, 4 * index:4 * index + 620].copy()

    frames = tuple(ScanFrame(index, time.time(), (448, 620), crop(index)) for index in range(13, 25))
    assert scan_keyframes.candidate_offset(frames, reference=crop(12)) > 0


def test_reference_diagonal_and_queue_diagonal_accept_same_straight_path(monkeypatch: pytest.MonkeyPatch) -> None:
    reference, frames = inputs()
    monkeypatch.setattr(scan_keyframes.cv2, "phaseCorrelate", lambda *args: ((1, .75), .95))
    assert scan_keyframes.candidate_offset(frames, reference=reference) == 2
