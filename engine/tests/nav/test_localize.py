"""小地图定位：合成地图里裁一块小地图，应能定位回中心坐标；无关画面不乱给坐标。"""

from __future__ import annotations

import cv2
import numpy as np
import pytest

from gamepilot.nav.localize import MIN_SCORE, locate


def _textured_map(width: int = 400, height: int = 300, seed: int = 7) -> np.ndarray:
    rng = np.random.default_rng(seed)
    base = rng.integers(0, 256, size=(height, width), dtype=np.uint8)
    blurred = cv2.GaussianBlur(base, (0, 0), 2.0)
    return cv2.cvtColor(blurred, cv2.COLOR_GRAY2BGR)


def test_locates_minimap_patch_back_to_its_center() -> None:
    world = _textured_map()
    size = 80
    left, top = 150, 90
    patch = world[top : top + size, left : left + size].copy()
    pose = locate(world, patch)
    assert pose is not None
    assert abs(pose.x - (left + size / 2)) <= 1.0
    assert abs(pose.y - (top + size / 2)) <= 1.0
    assert pose.score >= MIN_SCORE


def test_small_foreground_marker_does_not_break_matching() -> None:
    world = _textured_map()
    size = 80
    left, top = 40, 60
    patch = world[top : top + size, left : left + size].copy()
    # 中心有一小块不属于地图的标记：整体相关性仍足够高，定位不受影响
    cv2.circle(patch, (size // 2, size // 2), 10, (0, 0, 255), -1)
    pose = locate(world, patch)
    assert pose is not None
    assert abs(pose.x - (left + size / 2)) <= 2.0
    assert abs(pose.y - (top + size / 2)) <= 2.0


def test_unrelated_image_returns_none() -> None:
    world = _textured_map(seed=1)
    other = _textured_map(seed=99)[:80, :80].copy()
    assert locate(world, other) is None


def test_constant_and_low_texture_templates_are_rejected() -> None:
    world = _textured_map()
    for value in (0, 90, 255):
        flat = np.full((80, 80, 3), value, dtype=np.uint8)
        assert locate(world, flat) is None
        assert locate(np.full_like(world, value), world[:80, :80]) is None
    low = np.full((80, 80, 3), 90, dtype=np.uint8)
    low[40, 40] = 91
    assert locate(world, low) is None


def test_duplicate_regions_are_ambiguous() -> None:
    world = _textured_map()
    patch = world[30:90, 30:90].copy()
    world[180:240, 250:310] = patch
    assert locate(world, patch) is None


@pytest.mark.parametrize(
    "bad",
    [
        None,
        np.array(0),
        np.zeros((20, 20, 4), dtype=np.uint8),
        np.full((20, 20, 3), np.nan),
        np.zeros((0, 0), dtype=np.uint8),
    ],
)
def test_invalid_inputs_return_none(bad: object) -> None:
    world = _textured_map()
    assert locate(world, bad) is None
    assert locate(bad, world[:40, :40]) is None


def test_grayscale_match_is_supported() -> None:
    world = cv2.cvtColor(_textured_map(), cv2.COLOR_BGR2GRAY)
    pose = locate(world, world[90:150, 150:210])
    assert pose is not None and pose.x == 180 and pose.y == 120


def test_too_small_or_larger_than_map_returns_none() -> None:
    world = _textured_map(width=100, height=100)
    assert locate(world, np.zeros((8, 8, 3), dtype=np.uint8)) is None
    assert locate(world, np.zeros((200, 200, 3), dtype=np.uint8)) is None
