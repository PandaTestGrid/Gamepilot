"""小地图选区：校验与裁剪。"""

from __future__ import annotations

from typing import Any

import numpy as np
import pytest

from gamepilot.nav import roi


@pytest.mark.parametrize(
    "raw",
    [
        None,
        "roi",
        [0.1, 0.2, 0.3],
        [0.1, 0.2, 0.3, 0.4, 0.5],
        [0.1, "0.2", 0.3, 0.4],
        [0.1, 0.2, float("nan"), 0.4],
        [True, 0.0, 0.5, 0.5],
        [0.9, 0.1, 0.2, 0.2],
        [0.1, 0.9, 0.2, 0.2],
        [-0.1, 0.0, 0.2, 0.2],
        [0.0, 0.0, 0.0, 0.5],
    ],
)
def test_parse_roi_rejects_invalid(raw: Any) -> None:
    with pytest.raises(ValueError, match="小地图选区无效"):
        roi.parse_roi(raw)


@pytest.mark.parametrize("raw", [[0.1, 0.1, 0.01, 0.5], [0.1, 0.1, 0.5, 0.019]])
def test_parse_roi_rejects_too_small(raw: Any) -> None:
    with pytest.raises(ValueError, match="小地图选区太小"):
        roi.parse_roi(raw)


def test_parse_roi_accepts_frame_edges() -> None:
    assert roi.parse_roi([0.0, 0.0, 1.0, 1.0]) == (0.0, 0.0, 1.0, 1.0)
    assert roi.parse_roi([0.8, 0.85, 0.2, 0.15]) == pytest.approx((0.8, 0.85, 0.2, 0.15))


def test_crop_roi_uses_normalized_rect() -> None:
    frame = np.zeros((100, 200, 3), np.uint8)
    crop = roi.crop_roi(frame, (0.1, 0.2, 0.5, 0.4))
    assert crop is not None
    assert crop.shape == (40, 100, 3)
