"""Public offline pose stress data; no production acceptance policy is asserted.

Each generator yields (nominal_world_x, nominal_world_y, native_bgr8).
Coordinates are relative to the first crop, NOT integer pixel-correlation optima.
For unrelated=True, nominal coordinates label attempted motion only: the changed
scene has no correspondence and must not be treated as positive ground truth.
"""
from __future__ import annotations

from collections.abc import Iterator

import cv2
import numpy as np

Frame = tuple[int, int, np.ndarray]
_PHASES = ((0., 0.), (.12, .22), (-.18, -.24), (.2, .35), (-.12, -.33), (.05, .12))


def _render(image: np.ndarray, index: int, varying_phase: bool) -> np.ndarray:
    if not varying_phase:
        return image.copy()
    px, py = _PHASES[index % len(_PHASES)]
    return cv2.warpAffine(image, np.float32([[1, 0, px], [0, 1, py]]),
                          (image.shape[1], image.shape[0]), borderMode=cv2.BORDER_REPLICATE)


def _map(seed: int) -> np.ndarray:
    rng = np.random.default_rng(seed)
    page = np.full((1100, 1300, 3), (105, 125, 110), np.uint8)
    for index in range(350):
        x, y = (int(v) for v in rng.integers([0, 0], [1250, 1050]))
        w, h = (int(v) for v in rng.integers(12, 48, 2))
        color = tuple(int(v) for v in rng.integers(35, 220, 3))
        cv2.rectangle(page, (x, y), (x + w, y + h), color, -1)
        cv2.line(page, (x, y), (x + w, y + h), (35, 50, 45), 2)
        cv2.circle(page, (x + w, y + h), 5, (45, 90, 40), -1)
        if index % 5 == 0:
            cv2.putText(page, str(index + seed), (x, y + 10), cv2.FONT_HERSHEY_SIMPLEX,
                        .35, (230, 230, 215), 1, cv2.LINE_AA)
    return page


def map_loop_frames(*, varying_phase: bool = True) -> Iterator[Frame]:
    """Small steps, L turn, reverse, loop closure, then negative world positions."""
    page = _map(83)
    path = ([(x, 0) for x in range(0, 241, 20)]
            + [(240, y) for y in range(20, 181, 20)]
            + [(x, 180) for x in range(220, -1, -20)]
            + [(0, y) for y in range(160, -1, -20)]
            + [(x, -20) for x in range(-20, -121, -20)]
            + [(x, -20) for x in range(-100, 1, 20)])
    for index, (x, y) in enumerate(path):
        crop = page[300 + y:660 + y, 300 + x:780 + x]
        yield x, y, _render(crop, index, varying_phase)


def repeated_row_frames(*, unique: bool = True, varying_phase: bool = True) -> Iterator[Frame]:
    """90px aliases: unique row labels distinguish positives; False is ambiguous."""
    row = np.full((90, 480, 3), 250, np.uint8)
    cv2.putText(row, 'Settings / enable service', (12, 32), cv2.FONT_HERSHEY_SIMPLEX,
                .55, (25, 25, 25), 1, cv2.LINE_AA)
    cv2.line(row, (8, 82), (472, 82), (215, 215, 215), 1)
    for x in (340, 390, 440):
        cv2.circle(row, (x, 57), 7, (100, 100, 100), 1)
    page = np.tile(row, (22, 1, 1))
    if unique:
        for index in range(22):
            cv2.putText(page, f'ID {index * 173:04d}', (12, index * 90 + 64),
                        cv2.FONT_HERSHEY_SIMPLEX, .5, (60, 60, 60), 1, cv2.LINE_AA)
    for index, y in enumerate(list(range(0, 681, 17)) + list(range(663, -1, -17))):
        yield 0, y, _render(page[y:y + 540], index, varying_phase)


def header_animation_frames(*, unrelated: bool = False, varying_phase: bool = True) -> Iterator[Frame]:
    """Static header + animated badge; optionally replace all body landmarks."""
    page, other = _map(41), _map(927)
    header = np.full((58, 480, 3), 245, np.uint8)
    cv2.putText(header, 'MAP / HOME / SEARCH', (15, 35), cv2.FONT_HERSHEY_SIMPLEX,
                .7, (35, 35, 35), 1, cv2.LINE_AA)
    for index, y in enumerate(range(0, 301, 20)):
        scene = other if unrelated and index else page
        frame = _render(scene[200 + y:560 + y, 200:680], index, varying_phase)
        frame[:58] = header
        cv2.rectangle(frame, (395, 160), (420, 180),
                      (20 + index * 13, 40, 210 - index * 9), -1)
        yield 0, y, frame
