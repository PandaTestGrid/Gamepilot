"""导航地图图像处理：默认值 / clamp、二值化只含 0/255、反相、threshold=0 不二值化。"""

from __future__ import annotations

import numpy as np

from gamepilot.nav.model import Processing
from gamepilot.nav.processing import apply_processing, normalize_processing


def gradient(width: int = 256, height: int = 32) -> np.ndarray:
    """0..255 的水平渐变（三通道相同）。"""
    row = np.arange(width, dtype=np.uint8)
    return np.dstack([np.tile(row, (height, 1))] * 3)


def test_default_processing_is_identity() -> None:
    proc = Processing()
    assert proc.to_dict() == {"grayscale": False, "threshold": 0, "invert": False, "denoise": False, "bwRed": 0, "bwYellow": 0, "bwGreen": 0, "bwCyan": 0, "bwBlue": 0, "bwMagenta": 0, "levelBlack": 0, "levelWhite": 255, "levelGamma": 1.0, "levelOutBlack": 0, "levelOutWhite": 255}
    assert normalize_processing({}).to_dict() == proc.to_dict()
    assert normalize_processing(None).to_dict() == proc.to_dict()
    assert normalize_processing({"grayscale": "yes", "invert": 1}).to_dict() == proc.to_dict()
    assert np.array_equal(apply_processing(gradient(), proc), gradient())


def test_normalize_clamps_threshold_and_keeps_bools_strict() -> None:
    proc = normalize_processing({"threshold": 300, "grayscale": 1, "invert": "true", "denoise": True})
    assert proc.threshold == 255
    assert proc.grayscale is False
    assert proc.invert is False
    assert proc.denoise is True
    assert normalize_processing({"threshold": -10}).threshold == 0
    assert normalize_processing({"threshold": 128.6}).threshold == 129
    # bool 是 int 的子类，但 threshold 不把它当数字；字符串也不认
    assert normalize_processing({"threshold": True}).threshold == 0
    assert normalize_processing({"threshold": "128"}).threshold == 0


def test_threshold_outputs_only_black_and_white() -> None:
    source = gradient()
    result = apply_processing(source, Processing(threshold=128))
    assert result.shape == source.shape
    assert result.ndim == 3 and result.shape[2] == 3
    values = {int(value) for value in np.unique(result)}
    assert values <= {0, 255}
    assert values == {0, 255}


def test_invert_negates_original() -> None:
    source = gradient()
    result = apply_processing(source, Processing(invert=True))
    assert np.array_equal(result, 255 - source)


def test_grayscale_returns_three_equal_channels() -> None:
    source = np.dstack(
        [
            np.full((8, 8), 10, np.uint8),
            np.full((8, 8), 20, np.uint8),
            np.full((8, 8), 30, np.uint8),
        ]
    )
    result = apply_processing(source, Processing(grayscale=True))
    assert result.shape == (8, 8, 3)
    assert np.array_equal(result[:, :, 0], result[:, :, 1])
    assert np.array_equal(result[:, :, 1], result[:, :, 2])
    assert not np.array_equal(result[:, :, 0], source[:, :, 0])


def test_threshold_zero_does_not_binarize() -> None:
    result = apply_processing(gradient(), Processing(grayscale=True, threshold=0))
    assert len(np.unique(result)) > 2


def test_denoise_removes_single_pixel_noise() -> None:
    source = np.full((32, 32, 3), 100, np.uint8)
    noisy = source.copy()
    noisy[10, 10] = 255
    result = apply_processing(noisy, Processing(denoise=True))
    assert np.all(result == 100)


def test_black_white_weights_only_affect_their_channel() -> None:
    """纯红图只受红色通道权重影响，蓝色权重动不了它。"""
    red = np.full((8, 8, 3), (0, 0, 200), dtype=np.uint8)
    plain = apply_processing(red, Processing(grayscale=True))
    assert np.array_equal(apply_processing(red, Processing(bw_blue=100)), plain)
    assert int(apply_processing(red, Processing(bw_red=100)).mean()) > int(plain.mean())
    assert int(apply_processing(red, Processing(bw_red=-100)).mean()) < int(plain.mean())


def test_black_white_applies_before_threshold() -> None:
    """二值化时黑白权重仍然生效：提亮后能过阈值，压暗后过不了。"""
    red = np.full((8, 8, 3), (0, 0, 200), dtype=np.uint8)
    bright = apply_processing(red, Processing(bw_red=100, threshold=100))
    dark = apply_processing(red, Processing(bw_red=-100, threshold=100))
    assert int(bright.mean()) == 255
    assert int(dark.mean()) == 0


def test_levels_stretch_input_range() -> None:
    gradient = np.tile(np.arange(256, dtype=np.uint8), (4, 1))
    image = np.dstack([gradient] * 3)
    stretched = apply_processing(image, Processing(level_black=50, level_white=200))
    values = stretched[:, :, 0]
    assert int(values[0, 0]) == 0
    assert int(values[0, 255]) == 255
    assert int(values[0, 125]) > 100


def test_levels_gamma_and_output_range() -> None:
    gradient = np.tile(np.arange(256, dtype=np.uint8), (4, 1))
    image = np.dstack([gradient] * 3)
    plain = apply_processing(image, Processing(grayscale=True))
    brighter = apply_processing(image, Processing(level_gamma=2.0))
    assert int(brighter.mean()) > int(plain.mean())
    compressed = apply_processing(image, Processing(level_out_black=50, level_out_white=150))
    assert int(compressed.min()) >= 50
    assert int(compressed.max()) <= 150


def test_processing_roundtrips_through_dict() -> None:
    original = Processing(
        grayscale=True,
        threshold=140,
        invert=True,
        denoise=True,
        bw_red=40,
        bw_magenta=-30,
        level_black=10,
        level_white=240,
        level_gamma=1.5,
        level_out_black=20,
        level_out_white=230,
    )
    assert Processing.from_dict(original.to_dict()) == original


def test_bad_levels_fall_back_to_identity() -> None:
    proc = Processing.from_dict({"levelBlack": 200, "levelWhite": 100, "levelGamma": 0, "bwRed": 999})
    assert (proc.level_black, proc.level_white) == (0, 255)
    assert proc.level_gamma == 0.1
    assert proc.bw_red == 100
