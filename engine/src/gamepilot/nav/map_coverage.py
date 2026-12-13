"""Native saved-map coverage, deliberately separate from preview alpha.

Legacy maps used black for unknown pixels and have no mask. Conservatively trust
only non-black pixels: genuinely observed black is also unknown until recaptured.
Never fill holes or infer that a bounding rectangle has been observed. A present
but corrupt mask is an error, not permission to fall back to legacy inference.
"""

from __future__ import annotations

from pathlib import Path

import cv2
import numpy as np

from ..core.image_codec import read_image_file, write_image_file

COVERAGE_NAME = "coverage.png"


def normalize(coverage: np.ndarray, shape: tuple[int, int]) -> np.ndarray:
    mask = np.asarray(coverage)
    if mask.shape != shape or not np.isin(mask, (0, 1, 255)).all():
        raise ValueError("地图覆盖掩码无效")
    return mask.astype(bool)


def save(directory: Path, coverage: np.ndarray) -> None:
    write_image_file(directory / COVERAGE_NAME, coverage.astype(np.uint8) * 255)


def load(directory: Path, image: np.ndarray) -> np.ndarray:
    path = directory / COVERAGE_NAME
    if not path.exists():
        return np.any(image != 0, axis=2)
    mask = read_image_file(path, cv2.IMREAD_UNCHANGED)
    if mask is None:
        raise ValueError("地图覆盖掩码损坏")
    return normalize(mask, image.shape[:2])
