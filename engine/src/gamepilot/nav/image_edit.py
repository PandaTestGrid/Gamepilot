"""Native-resolution deterministic image edits; independent of navigation calibration."""
from __future__ import annotations

import os
import tempfile
from pathlib import Path
from typing import Any

import cv2
import numpy as np
from PIL import Image

from . import store


def render(image: np.ndarray, edits: object = None) -> np.ndarray:
    if edits is None:
        edits = {}
    if not isinstance(edits, dict):
        raise ValueError("edits 必须是对象")
    if set(edits) - {"rotate", "flipX", "flipY", "crop"}:
        raise ValueError("未知的图片编辑参数")
    height, width = image.shape[:2]
    if min(height, width) < 1 or max(height, width) > store.MAX_IMAGE_SIDE:
        raise ValueError(f"图片尺寸必须在 1..{store.MAX_IMAGE_SIDE} 像素内")
    angle = edits.get("rotate", 0)
    if type(angle) is not int or angle not in (0, 90, 180, 270):
        raise ValueError("rotate 必须是 0/90/180/270")
    for key in ("flipX", "flipY"):
        if type(edits.get(key, False)) is not bool:
            raise ValueError(f"{key} 必须是布尔值")
    crop = edits.get("crop", [0, 0, width, height])
    if not isinstance(crop, list) or len(crop) != 4 or any(type(n) is not int for n in crop):
        raise ValueError("crop 必须是原图整数像素 [x,y,width,height]")
    x, y, w, h = crop
    if x < 0 or y < 0 or w < 1 or h < 1 or x + w > width or y + h > height:
        raise ValueError("crop 超出原图范围")
    result = image[y:y+h, x:x+w].copy()
    if edits.get("flipX", False):
        result = cv2.flip(result, 1)
    if edits.get("flipY", False):
        result = cv2.flip(result, 0)
    if angle:
        result = np.rot90(result, -(angle // 90)).copy()
    return result


def preview(image: np.ndarray) -> dict[str, Any]:
    height, width = image.shape[:2]
    data, pw, ph = store.preview_data_url(image, max_side=1600)
    return {"image": data, "width": width, "height": height, "previewWidth": pw, "previewHeight": ph}


def export_image(image: np.ndarray, raw_path: object, fmt: object, *, overwrite: bool = False) -> str:
    if fmt not in ("png", "jpg", "pdf") or not isinstance(raw_path, str) or not raw_path.strip():
        raise ValueError("导出需要 png/jpg/pdf 格式及绝对路径")
    target = Path(raw_path)
    if not target.is_absolute() or target.suffix.lower() != f".{fmt}":
        raise ValueError("导出路径必须是与格式一致的绝对路径")
    target = target.resolve()
    if target.is_relative_to(store.maps_root().resolve()):
        raise ValueError("不能覆盖地图存储目录中的文件")
    if not target.parent.is_dir():
        raise ValueError("导出目录不存在")
    if target.exists() and (not overwrite or not target.is_file()):
        raise ValueError("导出目标已存在，请确认覆盖")
    fd, temporary = tempfile.mkstemp(prefix=".gamepilot-export-", suffix=f".{fmt}", dir=target.parent)
    os.close(fd)
    try:
        rgb = Image.fromarray(cv2.cvtColor(image, cv2.COLOR_BGR2RGB))
        rgb.save(temporary, format={"png": "PNG", "jpg": "JPEG", "pdf": "PDF"}[fmt])
        if overwrite:
            os.replace(temporary, target)
        else:
            # Link fails atomically if another writer created the target meanwhile.
            os.link(temporary, target)
        return str(target)
    finally:
        Path(temporary).unlink(missing_ok=True)
