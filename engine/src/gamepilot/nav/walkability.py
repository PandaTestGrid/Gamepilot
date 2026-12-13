"""Persistent independent three-state mask; atomic revisioned CAS snapshots."""
from __future__ import annotations

import base64
import io
from dataclasses import dataclass
from typing import Any

import cv2
import numpy as np

from . import store, walkability_ops, walkability_source

MASK_NAME = "walkability.npz"


@dataclass
class Snapshot:
    mask: np.ndarray
    locks: np.ndarray
    revision: int = 0


def _load(map_id: str, shape: tuple[int, int]) -> Snapshot:
    path = store.map_directory(map_id) / MASK_NAME
    if not path.exists():
        return Snapshot(np.zeros(shape, np.uint8), np.zeros(shape, bool))
    try:
        with np.load(path, allow_pickle=False) as document:
            mask, locks = document["mask"], document["locks"]
            raw_revision = document["revision"]
            if raw_revision.ndim != 0 or raw_revision.dtype.kind not in ("i", "u"):
                raise ValueError("revision")
            revision = walkability_ops.integer(raw_revision.item(), "revision", 1, 2**53-1)
        if mask.shape != shape or mask.dtype != np.uint8 or locks.shape != shape or locks.dtype != np.bool_:
            raise ValueError("shape")
        if revision < 1 or not np.isin(mask, (0, 1, 2)).all():
            raise ValueError("values")
        return Snapshot(mask, locks, revision)
    except (OSError, ValueError, KeyError) as error:
        raise ValueError("导航遮罩损坏，不能规划路线") from error


def load(map_id: str, *, required: bool = False) -> Snapshot:
    with store._LOCK:
        _navmap, image, coverage = walkability_source.load(map_id)
        snapshot = _load(map_id, image.shape[:2])
        if required and snapshot.revision == 0:
            raise ValueError("尚未保存导航遮罩，请先生成或编辑并保存")
        snapshot.mask[~coverage] = 0
        return snapshot


def update(map_id: str, revision: Any, operations: Any = None, candidate: Any = None, *, save: bool = False) -> Snapshot:
    with store._LOCK:
        _navmap, image, coverage = walkability_source.load(map_id)
        snapshot = _load(map_id, image.shape[:2])
        expected = walkability_ops.integer(revision, "revision", 0, 2**53-1)
        if expected != snapshot.revision:
            raise ValueError("导航遮罩版本冲突，请重新加载")
        snapshot.mask[~coverage] = 0
        if isinstance(candidate, dict) and "processing" not in candidate:
            candidate = {**candidate, "processing": _navmap.processing.to_dict()}
        walkability_ops.apply(snapshot.mask, snapshot.locks, coverage, image, operations, candidate)
        if save:
            if snapshot.revision >= 2**53-1:
                raise ValueError("导航遮罩版本达到上限，不能继续保存")
            snapshot.revision += 1
            buffer = io.BytesIO()
            np.savez_compressed(buffer, mask=snapshot.mask, locks=snapshot.locks, revision=np.array(snapshot.revision, np.int64))
            store._atomic_write(store.map_directory(map_id) / MASK_NAME, buffer.getvalue())
        return snapshot


def guard(map_id: str):
    """Cheap fail-closed saved-mask identity guard for each execution pulse."""
    path = store.map_directory(map_id) / MASK_NAME
    try:
        original = path.stat()
    except OSError as error:
        raise ValueError("导航遮罩缺失") from error

    def check() -> None:
        try:
            current = path.stat()
        except OSError as error:
            raise ValueError("导航遮罩已删除，请停止寻路") from error
        if (current.st_mtime_ns, current.st_size, current.st_ino) != (original.st_mtime_ns, original.st_size, original.st_ino):
            raise ValueError("导航遮罩已变化，请重新规划路线")
    return check


def _png(image: np.ndarray) -> str:
    ok, encoded = cv2.imencode(".png", image)
    if not ok:
        raise ValueError("导航遮罩编码失败")
    return "data:image/png;base64," + base64.b64encode(encoded.tobytes()).decode("ascii")


def payload(map_id: str, snapshot: Snapshot, *, include_raster: bool = True) -> dict[str, Any]:
    mask = snapshot.mask
    height, width = mask.shape
    scale = min(1, 1600/max(width, height))
    small = cv2.resize(mask, (max(1, round(width*scale)), max(1, round(height*scale))), interpolation=cv2.INTER_NEAREST)
    # BGR display palette; unknown transparent, blocked red, walkable green.
    palette = np.array([[0, 0, 0, 0], [70, 70, 230, 200], [100, 210, 70, 180]], dtype=np.uint8)
    return {"mapId": map_id, "revision": snapshot.revision, "saved": snapshot.revision > 0,
            "width": width, "height": height, "mask": _png(mask) if include_raster else "",
            "manualLocks": _png(snapshot.locks.astype(np.uint8)*255) if include_raster else "", "encoding": "png-gray-0-1-2",
            "binaryPreview": _png(np.array([127, 0, 255], dtype=np.uint8)[small]),
            "preview": _png(palette[small]), "previewWidth": small.shape[1], "previewHeight": small.shape[0],
            "counts": {name: int(np.count_nonzero(mask == state)) for state, name in enumerate(("unknown", "blocked", "walkable"))}}
