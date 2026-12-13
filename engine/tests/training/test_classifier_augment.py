"""分类器增强 / 裁片：形状、dtype、确定性、无翻转、验证取景与推理裁剪一致。"""

from __future__ import annotations

import cv2
import numpy as np
import pytest

from gamepilot.core.training import classifier_augment as aug

SIZE = (32, 96)  # W, H


def _frame() -> np.ndarray:
    frame = np.full((400, 600, 3), 90, np.uint8)
    cv2.rectangle(frame, (300, 100), (340, 220), (0, 0, 255), -1)  # 40×120 红框
    return frame


def _canvas() -> np.ndarray:
    return aug.context_patch(_frame(), (300, 100, 40, 120), SIZE)


def test_context_patch_covers_box_with_half_margin() -> None:
    canvas = _canvas()
    assert canvas.shape == (2 * SIZE[1], 2 * SIZE[0], 3) and canvas.dtype == np.uint8
    # 框在画布正中央占 W×H：中心红、四周灰
    h, w = canvas.shape[:2]
    assert tuple(canvas[h // 2, w // 2]) == (0, 0, 255)
    assert tuple(canvas[2, 2]) == (90, 90, 90)
    assert tuple(canvas[h // 4 + 3, w // 4 + 3]) == (0, 0, 255)  # 框左上角内侧
    assert tuple(canvas[h // 4 - 3, w // 4 - 3]) == (90, 90, 90)


def test_context_patch_clamps_outside_frame() -> None:
    frame = _frame()
    for rect in ((0, 0, 40, 120), (560, 280, 40, 120), (-10, -10, 30, 30)):
        patch = aug.context_patch(frame, rect, SIZE)
        assert patch.shape == (2 * SIZE[1], 2 * SIZE[0], 3)


def test_center_view_shape_dtype_range_and_channels() -> None:
    rgb = aug.make_view(_canvas(), SIZE, 0.05)
    assert rgb.shape == (3, SIZE[1], SIZE[0]) and rgb.dtype == np.float32
    assert rgb.min() >= 0.0 and rgb.max() <= 1.0
    # 红框：RGB 顺序下 R 通道最亮
    assert rgb[0, SIZE[1] // 2, SIZE[0] // 2] > 0.9 and rgb[2, SIZE[1] // 2, SIZE[0] // 2] < 0.1
    gray = aug.make_view(_canvas(), SIZE, 0.05, color="gray")
    assert gray.shape == (1, SIZE[1], SIZE[0]) and gray.dtype == np.float32


def test_center_view_is_deterministic_and_pad_widens_context() -> None:
    first = aug.make_view(_canvas(), SIZE, 0.05)
    assert np.array_equal(first, aug.make_view(_canvas(), SIZE, 0.05, mode="none", rng=np.random.default_rng(1)))
    tight = aug.make_view(_canvas(), SIZE, 0.0)
    loose = aug.make_view(_canvas(), SIZE, 0.3)
    assert tight[0].mean() > loose[0].mean()  # pad 越大，红色框占比越小


@pytest.mark.parametrize("mode", ["standard", "light"])
def test_augment_is_deterministic_for_same_seed(mode: str) -> None:
    canvas = _canvas()
    one = [aug.make_view(canvas, SIZE, 0.05, mode=mode, rng=np.random.default_rng(7)) for _ in range(2)]
    assert np.array_equal(one[0], one[1])
    other = aug.make_view(canvas, SIZE, 0.05, mode=mode, rng=np.random.default_rng(8))
    assert not np.array_equal(one[0], other)
    assert one[0].shape == (3, SIZE[1], SIZE[0]) and one[0].dtype == np.float32
    assert one[0].min() >= 0.0 and one[0].max() <= 1.0


def test_augment_never_flips_horizontally() -> None:
    # 左亮右暗的非对称图案：大量增强样本的亮度重心必须仍在左侧（镜像会翻到右侧）
    canvas = np.full((2 * SIZE[1], 2 * SIZE[0], 3), 40, np.uint8)
    canvas[:, : SIZE[0]] = 220
    rng = np.random.default_rng(0)
    skew = []
    for _ in range(60):
        view = aug.make_view(canvas, SIZE, 0.05, mode="standard", rng=rng).mean(axis=(0, 1))
        skew.append(view[: SIZE[0] // 2].mean() - view[SIZE[0] // 2 :].mean())
    assert min(skew) > 0.1
    # 竖直方向同理：上亮下暗仍然上亮
    canvas = np.full_like(canvas, 40)
    canvas[: SIZE[1]] = 220
    rng = np.random.default_rng(1)
    for _ in range(40):
        view = aug.make_view(canvas, SIZE, 0.05, mode="standard", rng=rng).mean(axis=(0, 2))
        assert view[: SIZE[1] // 2].mean() > view[SIZE[1] // 2 :].mean()


def test_augment_does_not_shift_hue() -> None:
    # 纯红画布：任何增强后 R 通道仍然显著大于 B（无色相旋转 / 通道互换）
    canvas = np.zeros((2 * SIZE[1], 2 * SIZE[0], 3), np.uint8)
    canvas[:, :] = (30, 30, 200)
    rng = np.random.default_rng(3)
    for _ in range(40):
        view = aug.make_view(canvas, SIZE, 0.05, mode="standard", rng=rng)
        assert view[0].mean() > view[2].mean() + 0.2


def test_jitter_actually_moves_the_view() -> None:
    canvas = _canvas()
    centre = aug.make_view(canvas, SIZE, 0.05)
    rng = np.random.default_rng(5)
    diffs = [np.abs(aug.make_view(canvas, SIZE, 0.05, mode="light", rng=rng) - centre).mean() for _ in range(20)]
    assert max(diffs) > 0.01


def test_batch_views_stacks() -> None:
    canvases = [_canvas(), _canvas()]
    batch = aug.batch_views(canvases, [1, 0, 1], SIZE, 0.05, color="rgb", mode="none", rng=None)
    assert batch.shape == (3, 3, SIZE[1], SIZE[0]) and batch.dtype == np.float32


def test_unknown_mode_is_rejected() -> None:
    with pytest.raises(ValueError, match="augment"):
        aug.make_view(_canvas(), SIZE, 0.05, mode="strong")
