"""Native-resolution classification in bounded tiles with filter halos."""
from typing import Any

import cv2
import numpy as np

from . import processing

TILE_SIDE = 1024


def classify(mask: np.ndarray, locks: np.ndarray, coverage: np.ndarray, image: np.ndarray,
             region: tuple[int, int, int, int], candidate: dict[str, Any], threshold: int) -> None:
    height, width = mask.shape
    x, y, w, h = region
    config = processing.normalize_processing(candidate.get("processing"))
    for top in range(y, y+h, TILE_SIDE):
        for left in range(x, x+w, TILE_SIDE):
            right, bottom = min(x+w, left+TILE_SIDE), min(y+h, top+TILE_SIDE)
            # Median filtering needs adjacent native pixels at internal tile edges.
            halo_x, halo_y = max(0, left-1), max(0, top-1)
            processed = processing.apply_processing(image[halo_y:min(height, bottom+1), halo_x:min(width, right+1)], config)
            gray = cv2.cvtColor(processed, cv2.COLOR_BGR2GRAY)[top-halo_y:bottom-halo_y, left-halo_x:right-halo_x]
            roi = np.s_[top:bottom, left:right]
            values = np.where(gray >= threshold, 2, 1).astype(np.uint8)
            values[~coverage[roi]] = 0
            np.copyto(mask[roi], values, where=~locks[roi])
