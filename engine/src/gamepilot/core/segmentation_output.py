"""Preview mask encoding and strict, bounded public request validation."""
from __future__ import annotations

import base64
import hashlib
import math
from typing import Any

import cv2
import numpy as np

from .image_codec import decode_frame_data_url
from .yolo.yolo_prompts import text_prompts


def image_from_url(value: object) -> np.ndarray:
    if not isinstance(value, str) or len(value) > 12 * 1024 * 1024:
        raise ValueError("分割图片无效或超过 12MiB")
    image = decode_frame_data_url(value)
    if image is None or image.shape[0] * image.shape[1] > 16_000_000:
        raise ValueError("分割图片无效或超过 1600 万像素")
    return image


def validate(params: dict[str, Any]) -> dict[str, Any]:
    mode = params.get("mode", "yoloe")
    if mode not in ("yoloe", "semantic"):
        raise ValueError("mode 必须是 yoloe 或 semantic")
    target = params.get("targetId")
    if not isinstance(target, str) or not target.strip():
        raise ValueError("targetId 必须是非空字符串")
    model = params.get("model")
    if model is not None and (not isinstance(model, str) or not model.strip()):
        raise ValueError("model 必须是非空字符串")
    conf = params.get("conf", .25)
    if isinstance(conf, bool) or not isinstance(conf, (int, float)) or not math.isfinite(conf) or not 0 <= conf <= 1:
        raise ValueError("conf 必须是 0 到 1 的数字")
    image = params.get("image")
    image_from_url(image)
    prompts = text_prompts(params.get("textPrompts"))
    examples = params.get("examples", [])
    if not isinstance(examples, list) or len(examples) + len(prompts) > 40:
        raise ValueError("分割提示最多 40 项，examples 必须是数组")
    cleaned = []
    for item in examples:
        if not isinstance(item, dict) or not isinstance(item.get("label"), str) or not item["label"].strip():
            raise ValueError("示例需要非空 label")
        rect = item.get("rect")
        if not isinstance(rect, (list, tuple)) or len(rect) != 4 or any(isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v) for v in rect):
            raise ValueError("rect 必须是归一化 [x,y,w,h]")
        x, y, w, h = rect
        if min(x, y) < 0 or min(w, h) <= 0 or x + w > 1.000001 or y + h > 1.000001:
            raise ValueError("rect 必须在参考图片范围内")
        reference = item.get("image", image)
        image_from_url(reference)
        cleaned.append({"rect": list(rect), "label": item["label"].strip(), "image": reference})
    if mode == "yoloe" and not prompts and not cleaned:
        raise ValueError("YOLOE 分割至少需要文字提示或示例框")
    if mode == "semantic" and (prompts or cleaned):
        raise ValueError("固定类别语义模型不支持文字或示例提示")
    exclusions = params.get("exclusions", [])
    if not isinstance(exclusions, list) or len(exclusions) > 32:
        raise ValueError("屏蔽区域最多 32 个")
    for rect in exclusions:
        if not isinstance(rect, (list, tuple)) or len(rect) != 4 or any(isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v) for v in rect):
            raise ValueError("屏蔽区域必须是归一化 [x,y,w,h]")
        x, y, w, h = rect
        if min(x, y) < 0 or min(w, h) <= 0 or x + w > 1 or y + h > 1:
            raise ValueError("屏蔽区域必须在画面范围内")
    walkable = _walkable(params.get("walkable"))
    return {"image": image, "targetId": target, "mode": mode, "model": model, "conf": float(conf), "textPrompts": prompts, "examples": cleaned, "exclusions": exclusions, "walkable": walkable}


def _number(value: object, name: str, low: float, high: float) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value) or not low <= value <= high:
        raise ValueError(f"walkable.{name} 必须是 {low}..{high} 范围内的有限数字")
    return float(value)


def _walkable(value: object) -> dict[str, Any] | None:
    """Grouped walkable decision options; classes are model labels (YOLOE: prompt labels)."""
    if value is None:
        return None
    if not isinstance(value, dict) or set(value) - {"classes", "floor", "ratio", "frames", "key", "hole", "connected", "blockConf"}:
        raise ValueError("walkable 必须是对象且不含未知配置项")
    classes = value.get("classes")
    if not isinstance(classes, list) or not 0 < len(classes) <= 64 or any(not isinstance(item, str) or not item.strip() for item in classes):
        raise ValueError("walkable.classes 必须是 1..64 个非空字符串")
    result: dict[str, Any] = {"classes": [item.strip() for item in classes]}
    for name, low, high in (("floor", 0.001, 1), ("ratio", .1, 10), ("hole", 0, .05), ("blockConf", 0.01, 1)):
        if name in value:
            result[name] = _number(value[name], name, low, high)
    if "frames" in value:
        frames = value["frames"]
        if isinstance(frames, bool) or not isinstance(frames, int) or not 1 <= frames <= 8:
            raise ValueError("walkable.frames 必须是 1..8 的整数")
        result["frames"] = frames
    if "key" in value:
        if not isinstance(value["key"], str) or len(value["key"]) > 128:
            raise ValueError("walkable.key 必须是不超过 128 字符的字符串")
        result["key"] = value["key"]
    if "connected" in value:
        if not isinstance(value["connected"], bool):
            raise ValueError("walkable.connected 必须是布尔值")
        result["connected"] = value["connected"]
    return result


def color(label: str) -> str:
    defaults = {"ground": "#28dc28", "obstacle": "#e62828"}
    return defaults.get(label.lower(), "#" + hashlib.sha256(label.encode()).hexdigest()[:6])


def encode_masks(class_map: np.ndarray, labels: list[str]) -> dict[str, Any]:
    """Class -1 is transparent. Pixel geometry is never inferred from boxes."""
    rgba = np.zeros((*class_map.shape, 4), np.uint8)
    classes = []
    for index, label in enumerate(labels):
        selected = class_map == index
        hex_color = color(label)
        rgb = tuple(int(hex_color[i:i + 2], 16) for i in (1, 3, 5))
        rgba[selected] = (*rgb[::-1], 255)  # OpenCV PNG encoder expects BGRA.
        classes.append({"id": index, "label": label, "color": hex_color, "pixels": int(selected.sum())})
    empty = not bool(np.any(rgba[..., 3]))
    ok, buffer = cv2.imencode(".png", rgba)
    if not ok:
        raise RuntimeError("分割 PNG 编码失败")
    return {"maskImage": "data:image/png;base64," + base64.b64encode(buffer).decode("ascii"), "classes": classes, "empty": empty}
