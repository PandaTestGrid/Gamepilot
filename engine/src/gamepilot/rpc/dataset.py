"""示范数据采集：把「游戏画面 + 当时用户按下的键」按顺序落盘。

这不是训练器，也不是推理：只负责把示范存成可复核的原始数据，
后续再整理成训练样本。目录结构：

    <config>/datasets/<datasetId>/
        meta.json         任务、键位、采样间隔、完成时间
        actions.jsonl     每帧一行 {index, t, action}
        frames/000001.jpg 与 actions.jsonl 的 index 对齐

界面只传 base64 JPEG；这里不自作主张转换屏幕坐标，也不偷偷丢样本。
"""

from __future__ import annotations

import base64
import binascii
import json
import os
import re
import time
import uuid
from typing import TYPE_CHECKING, Any

from ..config import config_dir
from ..protocol import (
    METHOD_DATASET_FRAME,
    METHOD_DATASET_LIST,
    METHOD_DATASET_READ,
    METHOD_DATASET_SAVE,
)
from .params import require_str

if TYPE_CHECKING:  # 避免循环导入
    from .stdio import RpcServer

__all__ = ["dataset_root", "register"]

_ID = re.compile(r"[0-9A-Za-z_-]{1,64}\Z")
_MAX_FRAMES = 60
_MAX_IMAGE_BYTES = 4 * 1024 * 1024


def dataset_root() -> str:
    return os.path.join(config_dir(), "datasets")


def _dataset_dir(dataset_id: str) -> str:
    if _ID.fullmatch(dataset_id) is None:
        raise ValueError("datasetId 必须是 1..64 位字母数字/_/-")
    return os.path.join(dataset_root(), dataset_id)


def _write_json(path: str, value: dict[str, Any]) -> None:
    tmp = f"{path}.tmp"
    with open(tmp, "w", encoding="utf-8") as handle:
        json.dump(value, handle, ensure_ascii=False, indent=2)
    os.replace(tmp, path)


def _append_actions(path: str, records: list[dict[str, Any]]) -> None:
    with open(path, "a", encoding="utf-8") as handle:
        for record in records:
            handle.write(json.dumps(record, ensure_ascii=False) + "\n")


def _decode_image(value: object) -> bytes:
    if not isinstance(value, str) or not value:
        raise ValueError("frame.image 必须是 base64 字符串")
    raw = value.split(",", 1)[1] if value.startswith("data:") else value
    try:
        data = base64.b64decode(raw, validate=True)
    except (binascii.Error, ValueError) as exc:
        raise ValueError("frame.image 不是合法 base64") from exc
    if not data:
        raise ValueError("frame.image 为空")
    if len(data) > _MAX_IMAGE_BYTES:
        raise ValueError("frame.image 超过 4MB，请先降分辨率")
    return data


def _frames(params: dict[str, Any]) -> list[dict[str, Any]]:
    frames = params.get("frames")
    if not isinstance(frames, list) or not 1 <= len(frames) <= _MAX_FRAMES:
        raise ValueError(f"frames 必须是 1..{_MAX_FRAMES} 项的数组")
    out: list[dict[str, Any]] = []
    for item in frames:
        if not isinstance(item, dict):
            raise ValueError("frame 必须是对象")
        action = item.get("action")
        at = item.get("t")
        if not isinstance(action, str):
            raise ValueError("frame.action 必须是字符串")
        if isinstance(at, bool) or not isinstance(at, (int, float)):
            raise ValueError("frame.t 必须是数字（毫秒时间戳）")
        out.append({"image": _decode_image(item.get("image")), "action": action, "t": float(at)})
    return out


def register(server: RpcServer) -> None:
    """注册 dataset 域；纯文件存储，不依赖设备会话。"""

    @server.method(METHOD_DATASET_SAVE)
    def _dataset_save(params: dict[str, Any]) -> dict[str, Any]:
        action = params.get("action")
        if action == "start":
            dataset_id = f"{time.strftime('%Y%m%d-%H%M%S')}-{uuid.uuid4().hex[:6]}"
            directory = _dataset_dir(dataset_id)
            os.makedirs(os.path.join(directory, "frames"), exist_ok=False)
            _write_json(
                os.path.join(directory, "meta.json"),
                {
                    "datasetId": dataset_id,
                    "task": str(params.get("task") or ""),
                    "keyBindings": str(params.get("keyBindings") or ""),
                    "intervalMs": int(params.get("intervalMs") or 0),
                    "startedAt": time.time(),
                    "count": 0,
                },
            )
            return {"datasetId": dataset_id, "dir": directory}

        dataset_id = require_str(params, "datasetId")
        directory = _dataset_dir(dataset_id)
        meta_path = os.path.join(directory, "meta.json")
        if not os.path.isfile(meta_path):
            raise ValueError(f"没有这个数据集：{dataset_id}")

        if action == "reset":
            # 只清除已验证 dataset 目录里的采样，不触碰其他示范或未知文件。
            with open(meta_path, encoding="utf-8") as handle:
                meta = json.load(handle)
            frames_dir = os.path.join(directory, "frames")
            for name in os.listdir(frames_dir):
                if re.fullmatch(r"[0-9]+\.jpg", name):
                    path = os.path.join(frames_dir, name)
                    if os.path.isfile(path):
                        os.remove(path)
            with open(os.path.join(directory, "actions.jsonl"), "w", encoding="utf-8"):
                pass
            meta["count"] = 0
            meta["startedAt"] = time.time()
            meta.pop("finishedAt", None)
            _write_json(meta_path, meta)
            return {"count": 0}

        if action == "append":
            frames = _frames(params)
            index_base = int(params.get("index") or 0)
            records: list[dict[str, Any]] = []
            for offset, frame in enumerate(frames):
                index = index_base + offset
                name = f"{index + 1:06d}.jpg"
                with open(os.path.join(directory, "frames", name), "wb") as handle:
                    handle.write(frame["image"])
                records.append({"index": index, "t": frame["t"], "action": frame["action"], "frame": f"frames/{name}"})
            _append_actions(os.path.join(directory, "actions.jsonl"), records)
            return {"count": len(records)}

        if action == "stop":
            with open(meta_path, encoding="utf-8") as handle:
                meta = json.load(handle)
            meta["count"] = int(params.get("count") or 0)
            meta["finishedAt"] = time.time()
            _write_json(meta_path, meta)
            return {"dir": directory, "count": meta["count"]}

        raise ValueError("dataset.save action 必须是 start/append/reset/stop")

    @server.method(METHOD_DATASET_LIST)
    def _dataset_list(_params: dict[str, Any]) -> dict[str, Any]:
        root = dataset_root()
        items: list[dict[str, Any]] = []
        if os.path.isdir(root):
            for name in os.listdir(root):
                meta_path = os.path.join(root, name, "meta.json")
                if _ID.fullmatch(name) is None or not os.path.isfile(meta_path):
                    continue
                try:
                    with open(meta_path, encoding="utf-8") as handle:
                        meta = json.load(handle)
                except (OSError, ValueError):
                    continue
                items.append(
                    {
                        "datasetId": name,
                        "task": str(meta.get("task") or ""),
                        "count": int(meta.get("count") or 0),
                        "startedAt": float(meta.get("startedAt") or 0),
                        "dir": os.path.join(root, name),
                    }
                )
        items.sort(key=lambda item: item["startedAt"], reverse=True)
        return {"datasets": items}

    @server.method(METHOD_DATASET_READ)
    def _dataset_read(params: dict[str, Any]) -> dict[str, Any]:
        directory = _dataset_dir(require_str(params, "datasetId"))
        meta_path = os.path.join(directory, "meta.json")
        if not os.path.isfile(meta_path):
            raise ValueError("没有这个数据集")
        with open(meta_path, encoding="utf-8") as handle:
            meta = json.load(handle)
        samples: list[dict[str, Any]] = []
        actions_path = os.path.join(directory, "actions.jsonl")
        if os.path.isfile(actions_path):
            with open(actions_path, encoding="utf-8") as handle:
                for line in handle:
                    line = line.strip()
                    if line:
                        samples.append(json.loads(line))
        return {"meta": meta, "samples": samples}

    @server.method(METHOD_DATASET_FRAME)
    def _dataset_frame(params: dict[str, Any]) -> dict[str, Any]:
        directory = _dataset_dir(require_str(params, "datasetId"))
        index = params.get("index")
        if isinstance(index, bool) or not isinstance(index, int) or index < 0:
            raise ValueError("index 必须是 >= 0 的整数帧号")
        name = f"{index + 1:06d}.jpg"
        path = os.path.join(directory, "frames", name)
        if not os.path.isfile(path):
            raise ValueError(f"没有第 {index} 帧")
        with open(path, "rb") as handle:
            return {"index": index, "image": base64.b64encode(handle.read()).decode()}
