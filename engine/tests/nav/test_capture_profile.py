"""Capture profile selection and pixel-preserving crop contract."""

import numpy as np
import pytest

from gamepilot.nav import capture_profile


def test_manual_defaults_to_full_frame() -> None:
    assert capture_profile.resolve_roi() is None
    assert capture_profile.resolve_roi("manual", None) is None
    frame = np.zeros((100, 200, 3), dtype=np.uint8)
    assert capture_profile.crop_frame(frame, None) is frame


@pytest.mark.parametrize("required", [False, True])
def test_world_map_default(required: bool) -> None:
    assert capture_profile.resolve_roi("world-map", require_roi=required) == (0.02, 0.12, 0.78, 0.66)


@pytest.mark.parametrize("profile", ["manual", "world-map"])
def test_explicit_roi_wins(profile: str) -> None:
    assert capture_profile.resolve_roi(profile, [0.1, 0.2, 0.3, 0.4]) == (0.1, 0.2, 0.3, 0.4)


@pytest.mark.parametrize("profile", ["unknown", "", "WORLD-MAP", None, True, 123, [], {}])
def test_invalid_profile_rejected_even_with_explicit_roi(profile: object) -> None:
    with pytest.raises(ValueError, match="profile"):
        capture_profile.resolve_roi(profile, [0, 0, 1, 1])


@pytest.mark.parametrize("roi", [[], [0, 0, 0.01, 0.5], [0.5, 0.5, 1, 1], [0, 0, float("nan"), 1]])
def test_world_map_does_not_hide_invalid_explicit_roi(roi: object) -> None:
    with pytest.raises(ValueError, match="选区"):
        capture_profile.resolve_roi("world-map", roi)


def test_manual_scan_still_requires_roi() -> None:
    with pytest.raises(ValueError, match="小地图选区无效"):
        capture_profile.resolve_roi(require_roi=True)


def test_world_map_crop_preserves_exact_pixels() -> None:
    frame = np.random.default_rng(11).integers(0, 32, size=(100, 200, 3), dtype=np.uint8)
    selected = capture_profile.resolve_roi("world-map")
    result = capture_profile.crop_frame(frame, selected)
    assert result.shape == (66, 156, 3)
    assert result.flags.c_contiguous
    np.testing.assert_array_equal(result, frame[12:78, 4:160])


def test_empty_crop_rejected() -> None:
    with pytest.raises(ValueError, match="选区太小"):
        capture_profile.crop_frame(np.empty((0, 0, 3), dtype=np.uint8), capture_profile.WORLD_MAP_ROI)
