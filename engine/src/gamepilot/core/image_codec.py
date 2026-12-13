"""图片编解码：data URL 解码 + 按路径读写（中文 / 非 ASCII 路径安全）。

**为什么不用 `cv2.imread` / `cv2.imwrite` 直接读写用户路径**：Windows 版 OpenCV 把路径
按**当前 ANSI 代码页**交给 C 的 `fopen`。中文系统默认代码页是 GBK（936），而 Python 传过去的
是 UTF-8 字节 —— 于是 `E:\\Notes\\game\\重复战斗\\templates\\region_1.png` 这种带中文的
工作区路径会直接写失败（`imwrite` 返回 False / `imread` 返回 None）；只在开启了
“Beta: 使用 UTF-8 提供全球语言支持”（代码页 65001）的机器上碰巧正常。

Python 的 `open()` 在 Windows 上走宽字符 API，不受代码页影响。所以文件级读写统一走
`read_image_file` / `write_image_file`（内部 `cv2.imdecode` / `cv2.imencode`），只有内存里的
编解码才直接用 cv2。识别器模板、AI 示例图、训练样本图这些跟着用户工作区路径走的文件都该走这里。
"""

from __future__ import annotations

import base64
import binascii
import os
from collections.abc import Sequence

import cv2
import numpy as np


def decode_frame_data_url(data: object) -> np.ndarray | None:
    """把 "data:image/...;base64,..." 解码成 BGR 图（弹窗传上来的示例快照）。"""
    if not isinstance(data, str) or not data.startswith("data:"):
        return None
    _, _, payload = data.partition(",")
    if not payload:
        return None
    try:
        raw = base64.b64decode(payload)
    except (ValueError, binascii.Error, OSError):
        return None
    buffer = np.frombuffer(raw, dtype=np.uint8)
    if buffer.size == 0:
        return None
    try:
        return cv2.imdecode(buffer, cv2.IMREAD_COLOR)
    except cv2.error:
        return None


def read_image_file(path: str | os.PathLike[str], flags: int = cv2.IMREAD_COLOR) -> np.ndarray | None:
    """按路径读图；文件不存在 / 读不了 / 不是图片都返回 None（与 `cv2.imread` 一致）。

    走 Python 文件 IO + `cv2.imdecode`，中文路径不受系统代码页影响。
    """
    try:
        with open(os.fspath(path), "rb") as handle:
            data = handle.read()
    except OSError:
        return None
    if not data:
        return None
    try:
        return cv2.imdecode(np.frombuffer(data, dtype=np.uint8), flags)
    except cv2.error:
        return None


def write_image_file(
    path: str | os.PathLike[str],
    image: np.ndarray,
    *,
    ext: str = ".png",
    params: Sequence[int] | None = None,
) -> None:
    """把图写进 `path`（`ext` 决定编码格式，`params` 如 JPEG 质量）。

    走 `cv2.imencode` + Python 文件 IO：中文路径不受系统代码页影响。
    写不进去（目录不存在、没权限、被杀软拦）抛 `OSError`，调用方把路径一起报给用户。
    """
    try:
        ok, buffer = cv2.imencode(ext, image, list(params or []))
    except cv2.error as error:
        raise OSError(f"图片编码失败（{ext}）：{error}") from error
    if not ok:
        raise OSError(f"图片编码失败（{ext}）")
    with open(os.fspath(path), "wb") as handle:
        handle.write(buffer.tobytes())
