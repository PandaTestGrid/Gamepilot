"""Independent workflow training annotations; recognizer references are never imported."""

from __future__ import annotations

import base64
import hashlib
import json
import math
import os
import threading
import uuid
from typing import Any

import cv2
import numpy as np

ANNOTATIONS_FILE = "annotations.json"
ANNOTATIONS_DIR = "annotations"
LOCK = threading.RLock()


def read_document(root: str) -> dict[str, Any]:
    path = os.path.join(root, ANNOTATIONS_FILE)
    if not os.path.exists(path):
        return {"version": 1, "groups": {}}
    with open(path, encoding="utf-8") as handle:
        data = json.load(handle)
    if not isinstance(data, dict) or not isinstance(data.get("groups"), dict):
        raise ValueError("annotations.json 必须包含 groups 对象")
    return data


def _write_document(root: str, document: dict[str, Any]) -> None:
    os.makedirs(root, exist_ok=True)
    path = os.path.join(root, ANNOTATIONS_FILE)
    temporary = path + "." + uuid.uuid4().hex + ".tmp"
    try:
        with open(temporary, "w", encoding="utf-8") as handle:
            json.dump(document, handle, ensure_ascii=False, indent=2)
        os.replace(temporary, path)
    finally:
        if os.path.exists(temporary):
            os.remove(temporary)


def image_path(root: str, relative: str) -> str:
    base = os.path.realpath(os.path.join(root, ANNOTATIONS_DIR))
    path = os.path.realpath(os.path.join(root, relative))
    if os.path.commonpath([base, path]) != base:
        raise ValueError("标注图片必须位于 annotations/ 目录")
    return path


def _frame_source(item: dict[str, Any]) -> dict[str, Any]:
    """Optional origin of an annotation: recording id + frame index, both or neither."""
    recording = item.get("recordingId")
    frame = item.get("frameIndex")
    if recording is None and frame is None:
        return {}
    if not isinstance(recording, str) or not recording.strip():
        raise ValueError("标注 recordingId 必须是非空字符串")
    if isinstance(frame, bool) or not isinstance(frame, int) or frame < 0:
        raise ValueError("标注 frameIndex 必须是非负整数")
    return {"recordingId": recording.strip(), "frameIndex": frame}


def save(
    root: str,
    label: str,
    annotations: object,
    *,
    old_label: str | None = None,
    include_images: bool = True,
) -> dict[str, Any]:
    """Save a group, optionally returning metadata without image data URLs.

    The default response remains identical to load(). Callers that only need an
    acknowledgement can skip image serialization with include_images=False.
    Image preparation is request-local: no retained source images or stale assets.
    """
    if not isinstance(annotations, list):
        raise ValueError("annotations 必须是数组")
    prepared = []
    images: dict[str, bytes] = {}
    sources: dict[str, tuple[str, int, int]] = {}
    for item in annotations:
        if not isinstance(item, dict):
            raise ValueError("annotations 每项必须是对象")
        rect = item.get("rect")
        if (
            not isinstance(rect, (list, tuple))
            or len(rect) != 4
            or any(isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v) for v in rect)
            or rect[2] <= 0
            or rect[3] <= 0
        ):
            raise ValueError("标注 rect 必须是有效的归一化 [x,y,w,h]")
        category = item.get("label") or label
        if not isinstance(category, str) or not category.strip():
            raise ValueError("标注 label 必须是非空字符串")
        data = item.get("image")
        if not isinstance(data, str) or not data.startswith("data:image/") or ";base64," not in data:
            raise ValueError("标注 image 必须是有效图片 data URL")
        source = sources.get(data)
        if source is None:
            try:
                raw = base64.b64decode(data.partition(",")[2], validate=True)
                image = cv2.imdecode(np.frombuffer(raw, dtype=np.uint8), cv2.IMREAD_COLOR)
            except (ValueError, cv2.error):
                image = None
            if image is None:
                raise ValueError("标注 image 无法解码")
            ok, buffer = cv2.imencode(".png", image)
            if not ok:
                raise ValueError("标注图片编码失败")
            content = buffer.tobytes()
            relative = f"{ANNOTATIONS_DIR}/{hashlib.sha256(content).hexdigest()}.png"
            images[relative] = content
            source = (relative, int(image.shape[1]), int(image.shape[0]))
            sources[data] = source
        relative, width, height = source
        entry = {
            **{k: v for k, v in item.items() if k not in ("image", "template", "recordingId", "frameIndex")},
            "rect": list(rect),
            "label": category.strip(),
            "template": relative,
            "width": width,
            "height": height,
        }
        entry.update(_frame_source(item))
        prepared.append(entry)
    with LOCK:
        document = read_document(root)
        if old_label and old_label != label and label in document["groups"]:
            raise ValueError(f"标注归属已存在: {label}")
        for relative, content in images.items():
            path = image_path(root, relative)
            os.makedirs(os.path.dirname(path), exist_ok=True)
            if not os.path.exists(path):
                temporary = path + "." + uuid.uuid4().hex + ".tmp"
                try:
                    with open(temporary, "wb") as handle:
                        handle.write(content)
                    os.replace(temporary, path)
                finally:
                    if os.path.exists(temporary):
                        os.remove(temporary)
        groups = document["groups"]
        changed = groups.get(label) != prepared if prepared else label in groups
        if old_label and old_label != label and old_label in groups:
            groups.pop(old_label)
            changed = True
        if prepared:
            groups[label] = prepared
        else:
            # 保存空标注 = 这一组没有了：留着空分组只会在体检里变成一个 0 框的幽灵类别
            groups.pop(label, None)
        if changed:
            _write_document(root, document)
    # The normalized entries and canonical PNG bytes are already in memory. Do
    # not reread the manifest/assets or encode the same image for every box.
    if include_images:
        payloads = {
            relative: "data:image/png;base64," + base64.b64encode(data).decode("ascii")
            for relative, data in images.items()
        }
        prepared = [{**entry, "image": payloads[entry["template"]]} for entry in prepared]
    return {"label": label, "annotations": prepared, "count": len(prepared)}


def load(root: str, label: str) -> dict[str, Any]:
    with LOCK:
        entries = read_document(root)["groups"].get(label, [])
        annotations = []
        payloads: dict[str, str] = {}
        for entry in entries:
            path = image_path(root, str(entry.get("template") or ""))
            if path not in payloads:
                with open(path, "rb") as handle:
                    payloads[path] = "data:image/png;base64," + base64.b64encode(handle.read()).decode("ascii")
            annotations.append({**entry, "image": payloads[path]})
        return {"label": label, "annotations": annotations, "count": len(annotations)}


def rename(root: str, old: str, new: str) -> None:
    if old == new:
        return
    with LOCK:
        document = read_document(root)
        if old not in document["groups"]:
            return
        if new in document["groups"]:
            raise ValueError(f"标注归属已存在: {new}")
        document["groups"][new] = document["groups"].pop(old)
        _write_document(root, document)
