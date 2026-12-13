"""图片文件读写：中文 / 非 ASCII 路径在 GBK 代码页的 Windows 上也不能失败。

背景：Windows 版 OpenCV 的 `cv2.imread` / `cv2.imwrite` 把路径按**当前 ANSI 代码页**
交给 C 的 `fopen`。中文系统默认代码页是 GBK（936），而 Python 传过去的是 UTF-8 字节 ——
于是 `E:\\Notes\\game\\重复战斗\\templates\\region_1.png` 这种工作区路径会直接写不进去
（录制模板时报 `模板图写入失败`），只有开了 “Beta: 使用 UTF-8” 的机器碰巧正常。

图片文件读写统一走 `core.image_codec.read_image_file` / `write_image_file`（Python 文件 IO
+ `cv2.imdecode/imencode`）。这里钉住：中文路径能写能读，且不能再退回去用 cv2 的文件 API。
"""

from __future__ import annotations

from pathlib import Path

import cv2
import numpy as np
import pytest

from gamepilot.core.frame import Frame
from gamepilot.core.image_codec import read_image_file, write_image_file
from gamepilot.core.recognizer import TemplateRecognizer


def _striped(width: int = 160, height: int = 80, cell: int = 8) -> np.ndarray:
    """带纹理的图：纯色图做模板匹配无判别力，测试也别用纯色。"""
    image = np.full((height, width, 3), 24, dtype=np.uint8)
    yy, xx = np.mgrid[0:height, 0:width]
    mask = ((xx // cell + yy // cell) % 2 == 0)[:, :, None]
    image[:] = np.where(mask, np.array([230] * 3, np.uint8), np.array([70] * 3, np.uint8))
    return image


def test_write_read_roundtrip_with_chinese_path(tmp_path: Path) -> None:
    directory = tmp_path / "重复战斗" / "templates"
    directory.mkdir(parents=True)
    path = directory / "region_1.png"
    image = _striped()

    write_image_file(path, image)

    assert path.is_file()
    loaded = read_image_file(path)
    assert loaded is not None
    assert np.array_equal(loaded, image)


def test_jpeg_quality_params_are_forwarded(tmp_path: Path) -> None:
    path = tmp_path / "中文 目录" / "示例.jpg"
    path.parent.mkdir(parents=True)

    write_image_file(path, _striped(), ext=".jpg", params=[cv2.IMWRITE_JPEG_QUALITY, 90])

    loaded = read_image_file(path)
    assert loaded is not None
    assert loaded.shape[:2] == (80, 160)


def test_read_missing_or_broken_returns_none(tmp_path: Path) -> None:
    assert read_image_file(tmp_path / "没有这个.png") is None
    broken = tmp_path / "坏图.png"
    broken.write_bytes(b"not an image")
    assert read_image_file(broken) is None


def test_write_missing_directory_raises_oserror(tmp_path: Path) -> None:
    with pytest.raises(OSError):
        write_image_file(tmp_path / "不存在" / "region_1.png", _striped())


def test_file_io_does_not_use_cv2_path_api(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    """回归护栏：改回 cv2 的文件 API，中文系统的机器上就会再次写不进去。"""

    def boom(*_args: object, **_kwargs: object) -> None:
        raise AssertionError("不要用 cv2.imread / cv2.imwrite 读写用户路径（中文路径会失败）")

    monkeypatch.setattr(cv2, "imread", boom)
    monkeypatch.setattr(cv2, "imwrite", boom)
    path = tmp_path / "重复战斗" / "templates" / "region_1.png"
    path.parent.mkdir(parents=True)

    write_image_file(path, _striped())

    assert read_image_file(path) is not None


def test_template_recognizer_reads_template_from_chinese_path(tmp_path: Path) -> None:
    directory = tmp_path / "重复战斗" / "templates"
    directory.mkdir(parents=True)
    template = _striped()
    path = directory / "region_1.png"
    write_image_file(path, template)

    recognizer = TemplateRecognizer(label="region_1", path=str(path), threshold=0.8)
    frame = Frame(image=template.copy(), size=(160, 80), index=1)

    detections = recognizer.detect(frame)
    assert detections
    assert detections[0].label == "region_1"
