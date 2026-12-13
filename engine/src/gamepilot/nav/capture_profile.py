"""Server-owned capture ROI selection and cropping for navigation capture profiles."""

from __future__ import annotations

import numpy as np

from .roi import Roi, crop_roi, parse_roi

WORLD_MAP_ROI: Roi = (0.02, 0.12, 0.78, 0.66)


def resolve_roi(profile: object = "manual", roi: object = None, *, require_roi: bool = False) -> Roi | None:
    """Validate the profile, then prefer explicit ROI over its default.

    Manual capture without ROI keeps the full frame. Scans require a resolved
    ROI, retaining the legacy missing-ROI error for manual callers. Null ROI is
    treated as absent, just as for legacy capture requests.
    """
    if not isinstance(profile, str) or profile not in ("manual", "world-map"):
        raise ValueError("未知的采集配置 profile（仅支持 manual 或 world-map）")
    if roi is not None:
        return parse_roi(roi)
    if profile == "world-map":
        return WORLD_MAP_ROI
    if require_roi:
        return parse_roi(None)
    return None


def crop_frame(frame: np.ndarray, roi: Roi | None) -> np.ndarray:
    """Crop a resolved selection without resizing or enhancing the map pixels."""
    if roi is None:
        return frame
    cropped = crop_roi(frame, roi)
    if cropped is None:
        raise ValueError("小地图选区太小，请重新框选")
    return cropped
