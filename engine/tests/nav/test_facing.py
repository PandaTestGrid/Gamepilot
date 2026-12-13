"""小地图朝向：**轮廓检测**——找中心那块轮廓，用「形心 → 轮廓最远点」定方向。

角度约定：0° = 上（北），顺时针 90° = 右（东）。
"""

from __future__ import annotations

import cv2
import numpy as np
import pytest

from gamepilot.nav.facing import FacingConfig, detect_facing

RED = (255, 0, 0)


def _background(size: int = 120, seed: int = 3) -> np.ndarray:
    """有点纹理的灰底小地图，避免全平坦导致 Otsu 无意义。"""
    rng = np.random.default_rng(seed)
    noise = rng.integers(40, 80, size=(size, size), dtype=np.uint8)
    base = cv2.GaussianBlur(noise, (0, 0), 1.5)
    return cv2.cvtColor(base, cv2.COLOR_GRAY2BGR)


def _minimap(angle_deg: float, size: int = 120) -> np.ndarray:
    """在中心画一个指向 angle_deg 的白色三角箭头。"""
    image = _background(size)
    center = np.array([size / 2.0, size / 2.0])
    tip = center + 18 * np.array([np.sin(np.radians(angle_deg)), -np.cos(np.radians(angle_deg))])
    left = center + 9 * np.array([np.sin(np.radians(angle_deg + 130)), -np.cos(np.radians(angle_deg + 130))])
    right = center + 9 * np.array([np.sin(np.radians(angle_deg - 130)), -np.cos(np.radians(angle_deg - 130))])
    polygon = np.array([tip, left, right], dtype=np.int32)
    cv2.fillPoly(image, [polygon], (255, 255, 255))
    return image


def config(**overrides: object) -> FacingConfig:
    base: dict[str, object] = {"radius": 0.2, "offset": 0.0, "clockwise": True}
    base.update(overrides)
    return FacingConfig.from_dict(base)


def test_up_is_zero() -> None:
    facing = detect_facing(_minimap(0), config())
    assert facing is not None
    assert facing.angle < 15 or facing.angle > 345


def test_right_down_left() -> None:
    right = detect_facing(_minimap(90), config())
    down = detect_facing(_minimap(180), config())
    left = detect_facing(_minimap(270), config())
    assert right is not None and abs(right.angle - 90) <= 20
    assert down is not None and abs(down.angle - 180) <= 20
    assert left is not None and abs(left.angle - 270) <= 20


def test_offset_and_counter_clockwise() -> None:
    offset = detect_facing(_minimap(0), config(offset=30))
    assert offset is not None and abs(offset.angle - 30) <= 15
    mirrored = detect_facing(_minimap(90), config(clockwise=False))
    assert mirrored is not None and abs(mirrored.angle - 270) <= 20


def test_far_marker_is_ignored() -> None:
    """离中心远的亮块（任务标记）不是箭头，不参与。"""
    image = _minimap(90)
    cv2.circle(image, (105, 105), 9, (255, 255, 255), -1)
    cv2.fillPoly(image, [np.array([[20, 20], [32, 30], [20, 40], [8, 30]], dtype=np.int32)], (255, 255, 255))
    facing = detect_facing(image, config())
    assert facing is not None
    assert abs(facing.angle - 90) <= 20


def test_color_hint_narrows_the_mask() -> None:
    image = _background()
    center = np.array([60.0, 60.0])
    tip = center + 18 * np.array([1.0, 0.0])
    left = center + 9 * np.array([-0.6, 0.8])
    right = center + 9 * np.array([-0.6, -0.8])
    cv2.fillPoly(image, [np.array([tip, left, right], dtype=np.int32)], (0, 0, 255))  # BGR 红
    facing = detect_facing(image, config(color=[255, 0, 0], tolerance=50))
    assert facing is not None
    assert abs(facing.angle - 90) <= 20


def test_flat_image_returns_none() -> None:
    flat = np.full((120, 120, 3), 90, dtype=np.uint8)
    assert detect_facing(flat, config()) is None


def test_tiny_image_returns_none() -> None:
    assert detect_facing(np.zeros((8, 8, 3), dtype=np.uint8), config()) is None


def test_config_roundtrip_and_clamp() -> None:
    parsed = FacingConfig.from_dict({"color": [10, 20, 30], "radius": 9, "offset": 400, "clockwise": False})
    assert parsed.color == (10, 20, 30)
    assert parsed.radius == 0.5
    assert parsed.offset == 180
    assert parsed.clockwise is False
    assert FacingConfig.from_dict({"radius": "x"}).configured is False
    assert FacingConfig.from_dict({"roi": [0.7, 0.02, 0.25, 0.3]}).configured is True

    arrow = FacingConfig.from_dict({"arrowRoi": [-1, 0.2, 2, 0.5]})
    assert arrow.arrow_roi == (0.0, 0.2, 1.0, 0.5)
    assert FacingConfig.from_dict({"arrowRoi": [0, 0, 0, 1]}).arrow_roi is None
    assert arrow.to_dict()["arrowRoi"] == [0.0, 0.2, 1.0, 0.5]


def test_arrow_roi_ignores_bright_background_outside_search_area() -> None:
    image = _background()
    cv2.fillPoly(image, [np.array([[95, 60], [70, 52], [70, 68]], dtype=np.int32)], (255, 255, 255))
    # A genuine arrow outside the ROI must not be selected.
    unrestricted = config(radius=0.5)
    restricted = config(radius=0.5, arrowRoi=[0.0, 0.0, 0.5, 1.0])
    assert detect_facing(image, unrestricted) is not None
    assert detect_facing(image, restricted) is None


def test_anchor_picks_which_arrow_when_several() -> None:
    """画面里多个箭头时，以你点选的那个位置为准。"""
    image = _background(160)
    # 左边的箭头（朝上）与右边的箭头（朝下），都不在画面正中
    cv2.fillPoly(image, [np.array([[50, 40], [43, 55], [57, 55]], dtype=np.int32)], (255, 255, 255))
    cv2.fillPoly(image, [np.array([[110, 120], [103, 105], [117, 105]], dtype=np.int32)], (255, 255, 255))

    # 两块距中心几乎相同：未指定锚点时应拒绝猜测。
    default = detect_facing(image, config(radius=0.6))
    assert default is None

    # 点左边那个（0.31, 0.30）→ 朝上
    picked = detect_facing(image, FacingConfig.from_dict({"radius": 0.6, "anchor": [0.31, 0.30]}))
    assert picked is not None
    assert picked.centroid[0] < 0.5 and picked.centroid[1] < 0.5

    # 点右边那个（0.69, 0.70）时，必须返回该锚点附近的轮廓
    picked_right = detect_facing(image, FacingConfig.from_dict({"radius": 0.6, "anchor": [0.69, 0.70]}))
    assert picked_right is not None
    assert picked_right.centroid[0] > 0.55 and picked_right.centroid[1] > 0.55


@pytest.mark.parametrize("color_hint", [False, True])
@pytest.mark.parametrize("shape", ["circle", "ellipse", "rectangle", "diamond"])
def test_non_arrow_shapes_are_rejected(shape: str, color_hint: bool) -> None:
    image = _background()
    white = (255, 255, 255)
    if shape == "circle":
        cv2.circle(image, (60, 60), 12, white, -1)
    elif shape == "ellipse":
        cv2.ellipse(image, (60, 60), (8, 17), 30, 0, 360, white, -1)
    elif shape == "rectangle":
        cv2.rectangle(image, (52, 43), (68, 77), white, -1)
    else:
        cv2.fillPoly(image, [np.array([[60, 40], [72, 60], [60, 80], [48, 60]])], white)
    assert detect_facing(image, config(color=[255, 255, 255] if color_hint else None)) is None


@pytest.mark.parametrize("angle", [0, 45, 90, 180, 270])
def test_concave_chevron_tip_is_not_a_wing(angle: float) -> None:
    image = _background()
    points = np.array([[0, -22], [14, 9], [0, 2], [-14, 9]], dtype=float)
    radians = np.radians(angle)
    rotation = np.array([[np.cos(radians), -np.sin(radians)], [np.sin(radians), np.cos(radians)]])
    points = np.rint(points @ rotation.T + [60, 60]).astype(np.int32)
    cv2.fillPoly(image, [points], (255, 255, 255))
    facing = detect_facing(image, config())
    assert facing is not None
    assert abs((facing.angle - angle + 180) % 360 - 180) <= 20


def test_dark_arrow_and_low_contrast() -> None:
    image = 255 - _minimap(90)
    facing = detect_facing(image, config())
    assert facing is not None and abs(facing.angle - 90) <= 20
    low = np.full((120, 120, 3), 100, dtype=np.uint8)
    cv2.fillPoly(low, [np.array([[60, 40], [52, 67], [68, 67]])], (108, 108, 108))
    assert detect_facing(low, config()) is None


def test_polygon_roundtrip_and_restricts_search() -> None:
    polygon = [[0, 0], [0.3, 0], [0.3, 1], [0, 1]]
    parsed = config(polygon=polygon)
    assert parsed.to_dict()["roiPolygon"] == polygon
    assert FacingConfig.from_dict(parsed.to_dict()).polygon == parsed.polygon
    other = [[0.5, 0], [1, 0], [1, 1], [0.5, 1]]
    assert config(roiPolygon=other, polygon=polygon).to_dict()["roiPolygon"] == other
    assert config(roiPolygon=None, polygon=polygon).polygon is None
    assert detect_facing(_minimap(90), parsed) is None
    assert config(polygon=[[0, 0], [0, 0], [1, 1]]).polygon is None


@pytest.mark.parametrize("bad", [float("nan"), float("inf"), -float("inf"), 10**1000, True, "bad"])
def test_bad_config_data(bad: object) -> None:
    parsed = config(
        color=[bad, 0, 0],
        anchor=[bad, 0],
        roi=[0, 0, bad, 1],
        arrowRoi=[0, 0, 1, bad],
        polygon=[[0, 0], [1, 0], [bad, 1]],
        radius=bad,
        offset=bad,
        tolerance=bad,
        min_area=bad,
    )
    assert parsed.color is None and parsed.anchor is None and parsed.roi is None
    assert parsed.arrow_roi is None and parsed.polygon is None
    assert detect_facing(_minimap(0), parsed) is not None


@pytest.mark.parametrize(
    "image",
    [
        None,
        np.array(0),
        np.zeros((20, 20, 4), dtype=np.uint8),
        np.full((20, 20, 3), np.nan),
        np.zeros((0, 0), dtype=np.uint8),
    ],
)
def test_invalid_image_returns_none(image: object) -> None:
    assert detect_facing(image, config()) is None


def test_invalid_direct_config_returns_none() -> None:
    assert detect_facing(_minimap(0), FacingConfig(radius=float("nan"))) is None
    assert detect_facing(_minimap(0), FacingConfig(anchor=(float("inf"), 0))) is None


def test_real_minimap_screenshot() -> None:
    """真实游戏小地图截图（92×75）：中心偏右上的金色箭头，角度应在 45° 左右。"""
    from pathlib import Path

    path = Path(__file__).parent / "fixtures" / "minimap-arrow.png"
    image = cv2.imread(str(path))
    assert image is not None
    facing = detect_facing(image, FacingConfig(roi=(0.7, 0.02, 0.25, 0.3), radius=0.2))
    assert facing is not None
    assert abs(facing.angle - 45) <= 20

    # 逆时针开关 → 镜像
    mirrored = detect_facing(image, FacingConfig.from_dict({"radius": 0.2, "clockwise": False}))
    assert mirrored is not None
    assert abs(mirrored.angle - (360 - facing.angle)) <= 1
