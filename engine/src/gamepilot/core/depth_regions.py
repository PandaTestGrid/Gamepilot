"""Small, frame-relative readouts; not metric distance or traversability."""
from __future__ import annotations

import numpy as np


def relative_regions(depth: np.ndarray) -> list[dict[str, object]]:
    """Median disparity in three middle-image patches, inverted to far=100.

    Patches occupy x=10..30%,40..60%,70..90%, y=40..60%.
    Avoid extrema and do not imply cross-frame scale consistency.
    """
    height, width = depth.shape
    regions = []
    for key, x in (("left", 0.1), ("center", 0.4), ("right", 0.7)):
        patch = depth[int(height * 0.4):max(int(height * 0.6), int(height * 0.4) + 1),
                      int(width * x):max(int(width * (x + 0.2)), int(width * x) + 1)]
        finite = patch[np.isfinite(patch)]
        score = round(float(np.clip(1 - np.median(finite), 0, 1)) * 100) if finite.size else None
        regions.append({"id": key, "x": x, "y": 0.4, "width": 0.2, "height": 0.2, "distance": score})
    return regions
