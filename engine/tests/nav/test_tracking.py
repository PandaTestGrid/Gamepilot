"""Synthetic fixed-north tracking checks; these are not real-game validation."""

from __future__ import annotations

import cv2
import numpy as np
import pytest

from gamepilot.nav import tracking
from gamepilot.nav.localize import Pose
from gamepilot.nav.tracking import TrackingConfig, track, track_diagnostic


def _world(width: int = 420, height: int = 320, seed: int = 7) -> np.ndarray:
    rng = np.random.default_rng(seed)
    noise = rng.integers(0, 256, (height, width), dtype=np.uint8)
    return cv2.cvtColor(cv2.GaussianBlur(noise, (0, 0), 1.3), cv2.COLOR_GRAY2BGR)


def _config(**kwargs: object) -> TrackingConfig:
    return TrackingConfig.from_dict({"roi": [0, 0, 1, 1], **kwargs})


def test_defaults_and_pose_type() -> None:
    cfg = _config()
    assert cfg.scale == 1 and cfg.anchor == (0.5, 0.5)
    assert cfg.min_score == 0.65 and cfg.rotating is False
    world = _world()
    pose = track(world, world[60:140, 100:180].copy(), cfg)
    assert isinstance(pose, Pose)
    assert (pose.x, pose.y) == (140, 100)
    assert pose.score > 0.99


def test_roi_crop_and_offset_player_anchor() -> None:
    world = _world()
    frame = np.zeros((240, 320, 3), np.uint8)
    frame[60:140, 80:160] = world[120:200, 220:300]
    cfg = _config(roi=[0.25, 0.25, 0.25, 1 / 3], anchor=[0.3, 0.7])
    pose = track(world, frame, cfg)
    assert pose is not None
    assert pose.x == pytest.approx(244, abs=1)
    assert pose.y == pytest.approx(176, abs=1)


@pytest.mark.parametrize("scale", [0.5, 0.8, 1.5, 2.0, 3.0])
def test_explicit_scale_maps_minimap_pixels_to_map_pixels(scale: float) -> None:
    world = _world()
    side = round(80 * scale)
    crop = world[70 : 70 + side, 90 : 90 + side]
    minimap = cv2.resize(crop, (80, 80), interpolation=cv2.INTER_AREA if scale > 1 else cv2.INTER_LINEAR)
    pose = track(world, minimap, _config(scale=scale, anchor=[0.25, 0.75]))
    assert pose is not None
    assert pose.x == pytest.approx(90 + side * 0.25, abs=1)
    assert pose.y == pytest.approx(70 + side * 0.75, abs=1)


def test_wrong_scale_is_not_guessed() -> None:
    world = _world()
    mini = cv2.resize(world[70:230, 90:250], (80, 80), interpolation=cv2.INTER_AREA)
    assert track(world, mini, _config()) is None


def test_hud_and_arrow_do_not_contribute_to_score() -> None:
    world = _world()
    mini = world[90:190, 140:240].copy()
    y, x = np.ogrid[:100, :100]
    outside = (x + 0.5 - 50) ** 2 + (y + 0.5 - 50) ** 2 > 46**2
    arrow = (x + 0.5 - 50) ** 2 + (y + 0.5 - 50) ** 2 <= 8**2
    mini[outside] = (0, 0, 255)
    mini[arrow] = (255, 255, 255)
    pose = track(world, mini, _config(minScore=0.99))
    assert pose is not None
    assert (pose.x, pose.y) == (190, 140)
    assert pose.score > 0.999


@pytest.mark.parametrize("scale", [0.5, 2.0])
def test_scaled_mask_excludes_hud_and_arrow_interpolation(scale: float) -> None:
    world = _world()
    side = round(100 * scale)
    mini = cv2.resize(world[50 : 50 + side, 80 : 80 + side], (100, 100), interpolation=cv2.INTER_AREA)
    y, x = np.ogrid[:100, :100]
    outside = (x + 0.5 - 50) ** 2 + (y + 0.5 - 50) ** 2 > 46**2
    arrow = (x + 0.5 - 50) ** 2 + (y + 0.5 - 50) ** 2 <= 8**2
    mini[outside | arrow] = 255
    pose = track(world, mini, _config(scale=scale))
    assert pose is not None
    assert pose.x == pytest.approx(80 + side / 2, abs=1)
    assert pose.y == pytest.approx(50 + side / 2, abs=1)


def test_masked_ncc_is_invariant_to_brightness_offset() -> None:
    world = _world()
    mini = (world[50:130, 70:150].astype(np.int16) + 30).clip(0, 255).astype(np.uint8)
    pose = track(world, mini, _config(minScore=0.99))
    assert pose is not None and (pose.x, pose.y) == (110, 90)


@pytest.mark.parametrize("anchor", [[0, 0], [1, 1]])
def test_anchor_edge_and_map_border_are_valid(anchor: list[float]) -> None:
    world = _world()
    pose = track(world, world[-80:, -80:].copy(), _config(anchor=anchor))
    assert pose is not None
    assert pose.x == 340 + 80 * anchor[0]
    assert pose.y == 240 + 80 * anchor[1]


def test_arrow_mask_follows_offset_anchor() -> None:
    world = _world()
    mini = world[90:190, 140:240].copy()
    y, x = np.ogrid[:100, :100]
    mini[(x + 0.5 - 35) ** 2 + (y + 0.5 - 60) ** 2 <= 8**2] = 255
    pose = track(world, mini, _config(anchor=[0.35, 0.6], minScore=0.99))
    assert pose is not None
    assert (pose.x, pose.y) == (175, 150)


def test_two_identical_locations_are_rejected() -> None:
    world = _world()
    mini = world[20:100, 30:110].copy()
    world[200:280, 300:380] = mini
    assert track(world, mini, _config()) is None


def test_periodic_texture_is_rejected() -> None:
    tile = _world(24, 24)
    world = np.tile(tile, (12, 16, 1))
    assert track(world, world[40:120, 50:130].copy(), _config()) is None


def test_flat_and_low_texture_and_unrelated_frames_are_rejected() -> None:
    world = _world()
    for value in (0, 90, 255):
        mini = np.full((80, 80, 3), value, np.uint8)
        assert track(world, mini, _config()) is None
        assert track(np.full_like(world, value), world[:80, :80], _config()) is None
    mini = np.full((80, 80, 3), 90, np.uint8)
    mini[30, 30] = 91
    assert track(world, mini, _config()) is None
    assert track(world, _world(80, 80, seed=99), _config()) is None


def test_hud_cannot_supply_texture_to_a_flat_minimap() -> None:
    mini = np.full((80, 80, 3), 80, np.uint8)
    mini[:10] = _world(80, 10)
    cv2.circle(mini, (40, 40), 5, (255, 255, 255), -1)
    assert track(_world(), mini, _config()) is None


@pytest.mark.parametrize(
    "raw",
    [
        None,
        [],
        {},
        {"roi": [0, 0, 1, 1], "unknown": 1},
        {"roi": [0, 0, 1, 1], "min_score": 0.7},
        {"roi": [0, 0, 1]},
        {"roi": [0, 0, 0, 1]},
        {"roi": [-0.1, 0, 1, 1]},
        {"roi": [0.5, 0, 0.6, 1]},
        {"roi": [False, 0, 1, 1]},
        {"roi": [0, 0, float("nan"), 1]},
        *[{"roi": [0, 0, 1, 1], "scale": value} for value in (True, "1", 0.09, 8.01, float("inf"))],
        *[{"roi": [0, 0, 1, 1], "minScore": value} for value in (True, "0.7", 0.49, 1.01, None)],
        *[{"roi": [0, 0, 1, 1], "anchor": value} for value in ([0], [0, 1, 2], [-0.1, 0.5], [1.1, 0.5], [True, 0])],
        *[{"roi": [0, 0, 1, 1], "rotating": value} for value in (0, 1, "false", None)],
    ],
)
def test_config_strict_validation(raw: object) -> None:
    with pytest.raises(ValueError):
        TrackingConfig.from_dict(raw)


def test_rotating_rejected_with_fixed_north_explanation() -> None:
    with pytest.raises(ValueError, match="固定朝北"):
        _config(rotating=True)


def test_direct_construction_is_validated_too() -> None:
    with pytest.raises(ValueError):
        TrackingConfig(roi=(0, 0, 2, 1))
    with pytest.raises(ValueError):
        TrackingConfig(roi=(0, 0, 1, 1), scale=True)


@pytest.mark.parametrize(
    "bad",
    [
        None,
        np.array(0),
        np.zeros((0, 10), np.uint8),
        np.zeros((20, 20, 4), np.uint8),
        np.zeros((80, 80), np.float32),
        np.zeros((1, 80), np.uint8),
    ],
)
def test_invalid_frame_shape_and_dtype_are_safe(bad: object) -> None:
    world = _world()
    assert track(world, bad, _config()) is None
    assert track(bad, world[:80, :80], _config()) is None


def test_frame_shape_is_used_for_roi_each_call() -> None:
    world = _world()
    cfg = _config(roi=[0.5, 0.5, 0.5, 0.5])
    assert track(world, np.zeros((2, 2, 3), np.uint8), cfg) is None
    frame = np.zeros((160, 160, 3), np.uint8)
    frame[80:, 80:] = world[50:130, 90:170]
    pose = track(world, frame, cfg)
    assert pose is not None and (pose.x, pose.y) == (130, 90)


def test_template_larger_than_map_and_scaled_too_small_are_safe() -> None:
    assert track(_world(40, 40), _world(80, 80), _config()) is None
    assert track(_world(), _world(80, 80), _config(scale=0.1)) is None
    with pytest.raises(ValueError, match="TrackingConfig"):
        track(_world(), _world(80, 80), {})


def test_grayscale_and_noncontiguous_images_are_supported() -> None:
    world = cv2.cvtColor(_world(), cv2.COLOR_BGR2GRAY)
    world = np.ascontiguousarray(world.T).T
    mini = world[60:140, 100:180]
    pose = track(world, mini, _config())
    assert pose is not None and (pose.x, pose.y) == (140, 100)


def test_diagnostic_low_texture_ignores_bright_hud_and_player_icon() -> None:
    mini = np.zeros((80, 80, 3), np.uint8)
    y, x = np.ogrid[:80, :80]
    outside = (x + 0.5 - 40) ** 2 + (y + 0.5 - 40) ** 2 > (0.46 * 80) ** 2
    arrow = (x + 0.5 - 40) ** 2 + (y + 0.5 - 40) ** 2 <= (0.08 * 80) ** 2
    mini[outside | arrow] = 255
    result = track_diagnostic(_world(), mini, _config())
    assert result.pose is None and result.reason == "low_texture"
    assert track(_world(), mini, _config()) is None


def test_diagnostic_ambiguity_uses_real_repeated_map_regions() -> None:
    world = _world()
    mini = world[20:100, 30:110].copy()
    world[200:280, 300:380] = mini
    result = track_diagnostic(world, mini, _config())
    assert result.pose is None and result.reason == "ambiguous"
    assert track(world, mini, _config()) is None


@pytest.mark.parametrize(
    ("image", "frame", "config", "reason"),
    [
        (None, _world(80, 80), _config(), "invalid_image"),
        (_world(), None, _config(), "invalid_image"),
        (_world(), _world(8, 8), _config(), "roi_too_small"),
        (_world(), _world(80, 80), _config(scale=0.1), "roi_too_small"),
        (_world(40, 40), _world(80, 80), _config(), "scale_out_of_bounds"),
        (_world(), _world(80, 80, seed=99), _config(), "no_match"),
    ],
)
def test_diagnostic_rejection_preserves_pose_only_behavior(image, frame, config, reason) -> None:
    result = track_diagnostic(image, frame, config)
    assert result.pose is None and result.reason == reason
    assert track(image, frame, config) is None


def test_diagnostic_insufficient_mask(monkeypatch) -> None:
    monkeypatch.setattr(tracking, "_mask", lambda shape, anchor: np.zeros(shape, np.float32))
    result = track_diagnostic(_world(), _world(80, 80), _config())
    assert result.pose is None and result.reason == "insufficient_mask"


def test_diagnostic_and_wrapper_match_once_and_return_same_pose(monkeypatch) -> None:
    world = _world()
    mini = world[60:140, 100:180]
    original_match = tracking._match
    calls = []

    def match(*args):
        calls.append(True)
        return original_match(*args)

    monkeypatch.setattr(tracking, "_match", match)
    result = track_diagnostic(world, mini, _config())
    assert len(calls) == 1
    assert result.reason is None and result.pose is not None
    assert track(world, mini, _config()) == result.pose
    assert len(calls) == 2


def test_large_map_coarse_to_fine_and_ambiguity() -> None:
    world = _world(4096, 600)
    mini = world[230:358, 3021:3149].copy()
    pose = track(world, mini, _config())
    assert pose is not None
    assert pose.x == pytest.approx(3085, abs=1)
    assert pose.y == pytest.approx(294, abs=1)
    world[100:228, 300:428] = mini
    assert track(world, mini, _config()) is None
