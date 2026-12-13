"""Durable named training datasets, independent of projects and workspaces.

The manifest is the commit point: content-addressed image assets are written first,
then a single atomic replacement publishes the complete pooled snapshot.
"""

from __future__ import annotations

import base64
import hashlib
import json
import os
import threading
import uuid
from collections.abc import Callable
from datetime import UTC, datetime
from pathlib import Path
from typing import TYPE_CHECKING, Any

from ...config import config_dir
from .. import workflow_annotations
from . import training_dataset_recordings, training_snapshot

if TYPE_CHECKING:
    from ..recording_owner import RecordingOwner

MANIFEST = "dataset.json"
LOCK = threading.RLock()

#: `load(progress=...)` 的相位：只报真实工作，不做假百分比。
PROGRESS_METADATA = "metadata"
PROGRESS_ASSETS = "assets"
PROGRESS_RECORDINGS = "recordings"
PROGRESS_COMPLETE = "complete"

#: (phase, completed, total)；metadata / recordings 没有可计量的总量，计数为 None。
ProgressCallback = Callable[[str, int | None, int | None], None]


def _root() -> Path:
    return Path(config_dir()) / "training-datasets"


def _directory(dataset_id: str) -> Path:
    try:
        valid = isinstance(dataset_id, str) and str(uuid.UUID(dataset_id)) == dataset_id
    except (ValueError, AttributeError):
        valid = False
    if not valid:
        raise ValueError("无效的训练数据集 id")
    return _root() / dataset_id


def _read(dataset_id: str) -> dict[str, Any]:
    path = _directory(dataset_id) / MANIFEST
    try:
        with path.open(encoding="utf-8") as handle:
            document = json.load(handle)
    except FileNotFoundError:
        raise ValueError("训练数据集不存在") from None
    if (
        not isinstance(document, dict)
        or document.get("version") != 1
        or document.get("id") != dataset_id
        or not isinstance(document.get("name"), str)
        or not isinstance(document.get("updatedAt"), str)
        or not isinstance(document.get("images"), list)
        or not isinstance(document.get("annotations"), list)
    ):
        raise ValueError("训练数据集清单无效")
    return document


def _atomic_write(path: Path, content: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(uuid.uuid4().hex + ".tmp")
    try:
        with temporary.open("wb") as handle:
            handle.write(content)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temporary, path)
    finally:
        if temporary.exists():
            temporary.unlink()


def _commit(directory: Path, document: dict[str, Any]) -> None:
    _atomic_write(directory / MANIFEST, json.dumps(document, ensure_ascii=False, indent=2).encode("utf-8"))


def _summary(document: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": document["id"],
        "name": document["name"],
        "updatedAt": document["updatedAt"],
        "images": len(document["images"]),
        "boxes": len(document["annotations"]),
    }


def list_datasets() -> dict[str, Any]:
    """Enumerate only this store's direct children; never inspect workflow files."""
    with LOCK:
        root = _root()
        if not root.exists():
            return {"datasets": []}
        datasets = []
        for child in root.iterdir():
            if not child.is_dir() or child.is_symlink():
                continue
            try:
                datasets.append(_summary(_read(child.name)))
            except (OSError, ValueError):
                # An unrelated directory or damaged manifest is not a dataset.
                continue
        datasets.sort(key=lambda item: (item["updatedAt"], item["id"]), reverse=True)
        return {"datasets": datasets}


def create(name: object) -> dict[str, Any]:
    if not isinstance(name, str) or not name.strip():
        raise ValueError("训练数据集名称不能为空")
    dataset_id = str(uuid.uuid4())
    document = {
        "version": 1,
        "id": dataset_id,
        "name": name.strip(),
        "updatedAt": datetime.now(UTC).isoformat(),
        "images": [],
        "annotations": [],
        "samples": [],
    }
    with LOCK:
        _commit(_directory(dataset_id), document)
    return {"id": dataset_id, "name": document["name"], "annotations": [], "images": []}


def load(
    dataset_id: str,
    *,
    session: RecordingOwner | None = None,
    progress: ProgressCallback | None = None,
) -> dict[str, Any]:
    """读取数据集；`progress` 收到**真实**的阶段进度（没有假百分比）。

    - `metadata`：清单读成功（无可计量总量）
    - `assets`：按图片 + 模板样本的**去重路径**计数（同一内容只读一次；`completed`
      每读完一个唯一资源 +1）
    - `recordings`：录像资源恢复阶段（只在真有时报；恢复本身没有可拆的进度，
      不编造百分比）
    - `complete`：只在整份 load 成功、即将返回时发一次
    """

    def report(phase: str, completed: int | None = None, total: int | None = None) -> None:
        if progress is not None:
            progress(phase, completed, total)

    with LOCK:
        document = _read(dataset_id)
        report(PROGRESS_METADATA)
        directory = _directory(dataset_id)
        # 资源按「相对路径」去重（图片与样本共用同一份缓存）：manifest 里 N 条引用
        # 但内容相同只算一次读取，assets 的 completed/total 也按这个口径。
        ordered: list[str] = []
        seen_paths: set[str] = set()
        for entry in (*document["images"], *(document.get("samples") or [])):
            relative = entry["path"]
            if relative not in seen_paths:
                seen_paths.add(relative)
                ordered.append(relative)
        total_assets = len(ordered)
        report(PROGRESS_ASSETS, 0, total_assets)
        payloads: dict[str, str] = {}
        for index, relative in enumerate(ordered, start=1):
            path = workflow_annotations.image_path(str(directory), relative)
            payloads[relative] = base64.b64encode(Path(path).read_bytes()).decode("ascii")
            report(PROGRESS_ASSETS, index, total_assets)
        images = [image["prefix"] + payloads[image["path"]] for image in document["images"]]
        sources: list[dict[str, Any] | None] = []
        for image in document["images"]:
            source = image.get("source")
            sources.append(dict(source) if isinstance(source, dict) else None)
        # 录像恢复是独立阶段：有的数据集根本没有录像资源，就不报。
        if document.get("recordingBundle") is not None:
            report(PROGRESS_RECORDINGS)
        recordings, mapping = training_dataset_recordings.restore(directory, document, session)
        for source in sources:
            if source is not None and source["recordingId"] in mapping:
                source["recordingId"] = mapping[source["recordingId"]]
        snapshot: dict[str, Any] = {"images": images, "annotations": document["annotations"]}
        # 只有真的存在录像帧来源时才带上这个字段：纯图片数据集保持原样
        if any(source is not None for source in sources):
            snapshot["sources"] = sources
        samples: list[dict[str, Any]] = []
        for sample in document.get("samples") or []:
            relative = sample["path"]
            source = sample.get("source")
            if isinstance(source, dict):
                source = dict(source)
                if source["recordingId"] in mapping:
                    source["recordingId"] = mapping[source["recordingId"]]
            else:
                source = None
            samples.append(
                {
                    "label": sample["label"],
                    "rect": list(sample["rect"]),
                    "width": sample["width"],
                    "height": sample["height"],
                    "image": sample["prefix"] + payloads[relative],
                    "enabled": sample.get("enabled", True) is not False,
                    **({"source": source} if source is not None else {}),
                }
            )
        result: dict[str, Any] = {
            "id": dataset_id,
            "name": document["name"],
            "annotationSnapshot": snapshot,
            **({"recordings": recordings} if recordings is not None else {}),
        }
        # 只有真的存了模板样本才带这个字段：纯标注数据集保持原响应。
        if samples:
            result["samples"] = samples
        # 只在全部成功、即将返回时发；中途抛错不会走到这里。
        report(PROGRESS_COMPLETE, total_assets, total_assets)
        return result


def current_recording_bundle(dataset_id: str) -> tuple[Path, str | None]:
    """Dataset directory + the bundle its current manifest points at (for GC)."""
    with LOCK:
        document = _read(dataset_id)
    relative = document.get("recordingBundle")
    return _directory(dataset_id), relative if isinstance(relative, str) else None


def _parse_sources(raw: object, count: int) -> list[dict[str, Any] | None]:
    """每张图片的来源（哪段录像的第几帧）：可缺省，缺省就是纯图片。"""
    if raw is None:
        return [None] * count
    if not isinstance(raw, list) or len(raw) != count:
        raise ValueError("imageSources 必须与 images 一一对应")
    sources: list[dict[str, Any] | None] = []
    for entry in raw:
        if entry is None:
            sources.append(None)
            continue
        if not isinstance(entry, dict) or set(entry) != {"recordingId", "frameIndex"}:
            raise ValueError("imageSources 每项必须是 null 或 {recordingId, frameIndex}")
        recording = entry["recordingId"]
        frame = entry["frameIndex"]
        if not isinstance(recording, str) or not recording.strip():
            raise ValueError("imageSources.recordingId 必须是非空字符串")
        if isinstance(frame, bool) or not isinstance(frame, int) or frame < 0:
            raise ValueError("imageSources.frameIndex 必须是非负整数")
        sources.append({"recordingId": recording.strip(), "frameIndex": frame})
    return sources


def _parse_samples(raw: object) -> list[dict[str, Any]]:
    """YOLOE 模板样本（带参考图）：跟数据集一起保存，重开/换帧后还在。

    结构：`{label, rect, width, height, image(data URL), source?: {recordingId, frameIndex}}`。
    """
    if raw is None:
        return []
    if not isinstance(raw, list):
        raise ValueError("samples 必须是数组")
    samples: list[dict[str, Any]] = []
    for item in raw:
        if not isinstance(item, dict):
            raise ValueError("samples 每项必须是对象")
        label = item.get("label")
        rect = item.get("rect")
        image = item.get("image")
        width = item.get("width")
        height = item.get("height")
        if not isinstance(label, str) or not label.strip():
            raise ValueError("samples.label 必须是非空字符串")
        if (
            not isinstance(rect, (list, tuple))
            or len(rect) != 4
            or not all(isinstance(value, (int, float)) and not isinstance(value, bool) for value in rect)
        ):
            raise ValueError("samples.rect 必须是 [x, y, w, h]")
        if not isinstance(image, str) or not image.startswith("data:image/"):
            raise ValueError("samples.image 必须是图片 data URL")
        if not isinstance(width, (int, float)) or not isinstance(height, (int, float)):
            raise ValueError("samples.width/height 必须是数字")
        source = item.get("source")
        enabled = item.get("enabled", True)
        if not isinstance(enabled, bool):
            raise ValueError("samples.enabled 必须是布尔值")
        if source is not None:
            if not isinstance(source, dict) or set(source) != {"recordingId", "frameIndex"}:
                raise ValueError("samples.source 必须是 {recordingId, frameIndex}")
            recording = source["recordingId"]
            frame = source["frameIndex"]
            if not isinstance(recording, str) or not recording.strip():
                raise ValueError("samples.source.recordingId 必须是非空字符串")
            if isinstance(frame, bool) or not isinstance(frame, int) or frame < 0:
                raise ValueError("samples.source.frameIndex 必须是非负整数")
            source = {"recordingId": recording.strip(), "frameIndex": frame}
        samples.append(
            {
                "label": label.strip(),
                "rect": [float(value) for value in rect],
                "width": float(width),
                "height": float(height),
                "image": image,
                "source": source,
                # 关掉的样本只是「不参与检测」，不能因此从数据集里消失
                "enabled": enabled,
            }
        )
    return samples


def _store_samples(directory: Path, samples: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """把模板参考图落到数据集目录（按内容哈希去重），清单里只记相对路径。"""
    stored: list[dict[str, Any]] = []
    for sample in samples:
        prefix, _, encoded = sample["image"].partition(",")
        content = base64.b64decode(encoded, validate=True)
        relative = f"{workflow_annotations.ANNOTATIONS_DIR}/{hashlib.sha256(content).hexdigest()}.image"
        path = Path(workflow_annotations.image_path(str(directory), relative))
        if not path.exists():
            _atomic_write(path, content)
        entry: dict[str, Any] = {
            "path": relative,
            "prefix": prefix + ",",
            "label": sample["label"],
            "rect": sample["rect"],
            "width": sample["width"],
            "height": sample["height"],
        }
        if sample["source"] is not None:
            entry["source"] = sample["source"]
        if sample.get("enabled") is False:
            entry["enabled"] = False
        stored.append(entry)
    return stored


def save(
    dataset_id: str,
    raw: object,
    *,
    image_sources: object = None,
    recordings: object = training_dataset_recordings.MISSING,
    session: RecordingOwner | None = None,
    samples: object = None,
) -> dict[str, Any]:
    # Training deliberately rejects empty input. Persistence explicitly permits
    # exactly the empty pooled contract, without admitting samples/extra fields.
    if isinstance(raw, dict) and set(raw) == {"images", "annotations"} and raw == {"images": [], "annotations": []}:
        snapshot = training_snapshot.AnnotationSnapshot((), ())
    else:
        snapshot = training_snapshot.parse(raw)
    with LOCK:
        document = _read(dataset_id)
        directory = _directory(dataset_id)
        sources = _parse_sources(image_sources, len(snapshot.images))
        images = []
        for index, data in enumerate(snapshot.images):
            prefix, _, encoded = data.partition(",")
            content = base64.b64decode(encoded, validate=True)
            relative = f"{workflow_annotations.ANNOTATIONS_DIR}/{hashlib.sha256(content).hexdigest()}.image"
            path = Path(workflow_annotations.image_path(str(directory), relative))
            if not path.exists():
                _atomic_write(path, content)
            entry: dict[str, Any] = {"path": relative, "prefix": prefix + ","}
            # 录像帧：记下来源，重开数据集才能回到「帧 N」而不是笼统的「图片 N」
            if sources[index] is not None:
                entry["source"] = sources[index]
            images.append(entry)
        document.update(
            updatedAt=datetime.now(UTC).isoformat(),
            images=images,
            samples=_store_samples(directory, _parse_samples(samples)),
            annotations=[
                {
                    "imageId": item.image_id,
                    "label": item.label,
                    "rect": list(item.rect),
                    "width": item.width,
                    "height": item.height,
                }
                for item in snapshot.annotations
            ],
        )
        training_dataset_recordings.save(directory, document, recordings, session)
        _commit(directory, document)
        result = {key: value for key, value in _summary(document).items() if key != "updatedAt"}
        if recordings is not training_dataset_recordings.MISSING:
            result.update(recordingsSaved=True, recordingCount=len(recordings))
        return result
