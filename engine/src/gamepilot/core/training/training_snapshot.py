"""Request-local, pooled training annotations; never read or mutate a user's workflow."""

from __future__ import annotations

import math
import os
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any

from .. import workflow_annotations
from . import training_snapshot_images

SOURCE_NAME = "当前标注"


@dataclass(frozen=True)
class SnapshotAnnotation:
    image_id: int
    label: str
    rect: tuple[float, ...]
    width: int
    height: int


@dataclass(frozen=True)
class AnnotationSnapshot:
    # Image strings are retained once per pool, not copied for every box.
    images: tuple[str, ...]
    annotations: tuple[SnapshotAnnotation, ...]

    def options(self) -> dict[str, Any]:
        return {
            "classes": sorted({item.label for item in self.annotations}),
            "sources": [{"workflow": SOURCE_NAME}],
        }


def parse(raw: object) -> AnnotationSnapshot:
    """Validate the complete snapshot, including unselected annotations/images."""
    if not isinstance(raw, dict) or set(raw) != {"images", "annotations"}:
        raise ValueError("annotationSnapshot 必须包含 images 和 annotations（不接受参考样本）")
    images, annotations = raw["images"], raw["annotations"]
    if not isinstance(images, list) or not images or not all(isinstance(image, str) for image in images):
        raise ValueError("annotationSnapshot.images 必须是非空图片字符串数组")
    if not isinstance(annotations, list) or not annotations:
        raise ValueError("annotationSnapshot.annotations 必须是非空标注数组")
    prepared = []
    for entry in annotations:
        if not isinstance(entry, dict) or set(entry) != {"imageId", "label", "rect", "width", "height"}:
            raise ValueError("快照标注必须包含 imageId、label、rect、width、height（不接受参考样本）")
        index = entry["imageId"]
        if isinstance(index, bool) or not isinstance(index, int) or not 0 <= index < len(images):
            raise ValueError("imageId 必须引用有效图片")
        label = entry["label"]
        if not isinstance(label, str) or not label.strip():
            raise ValueError("标注 label 必须是非空字符串")
        rect = entry["rect"]
        if (
            not isinstance(rect, (list, tuple))
            or len(rect) != 4
            or any(isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v) for v in rect)
            or min(rect) < 0
            or rect[2] <= 0
            or rect[3] <= 0
            or rect[0] + rect[2] > 1 + 1e-9
            or rect[1] + rect[3] > 1 + 1e-9
        ):
            raise ValueError("标注 rect 必须是图片范围内有效的归一化 [x,y,w,h]")
        for key in ("width", "height"):
            value = entry[key]
            if isinstance(value, bool) or not isinstance(value, int) or value <= 0:
                raise ValueError(f"标注 {key} 必须是正整数")
        prepared.append(SnapshotAnnotation(index, label.strip(), tuple(rect), entry["width"], entry["height"]))
    dimensions = []
    for data in images:
        image = training_snapshot_images.inspect(data)
        dimensions.append((image.width, image.height))
    for item in prepared:
        if dimensions[item.image_id] != (item.width, item.height):
            raise ValueError("标注 width/height 与图片尺寸不一致")
    return AnnotationSnapshot(tuple(images), tuple(prepared))


def source_group(image_id: int, sources: Sequence[dict[str, Any] | None] | None) -> str:
    """切分用的来源组：有来源录像 → `rec:<recordingId>`，否则每张图自成一组 `img:<imageId>`。"""
    source = sources[image_id] if sources is not None else None
    return f"rec:{source['recordingId']}" if source else f"img:{image_id}"


def source_frame_index(image_id: int, sources: Sequence[dict[str, Any] | None] | None) -> int | None:
    source = sources[image_id] if sources is not None else None
    return int(source["frameIndex"]) if source else None


def materialize(
    snapshot: AnnotationSnapshot,
    root: str,
    image_sources: Sequence[dict[str, Any] | None] | None = None,
) -> str:
    """Write only into a caller-owned private directory, with the stable source name.

    `image_sources`（与 `snapshot.images` 等长，已校验）给每条标注加上 `group` / `recordingId` /
    `frameIndex`，供按来源录像切分验证集；没有来源的图片各自成组（`img:<imageId>`）。
    """
    if image_sources is not None and len(image_sources) != len(snapshot.images):
        raise ValueError("imageSources 必须与 images 一一对应")
    flow = os.path.join(root, SOURCE_NAME)
    workflow_annotations.save(
        flow,
        SOURCE_NAME,
        [
            {
                "image": snapshot.images[item.image_id],
                # Pool identity is a source frame, even when two frames have identical bytes.
                "snapshotImageId": item.image_id,
                "label": item.label,
                "rect": item.rect,
                "width": item.width,
                "height": item.height,
                "group": source_group(item.image_id, image_sources),
                **(
                    {
                        "recordingId": image_sources[item.image_id]["recordingId"],
                        "frameIndex": image_sources[item.image_id]["frameIndex"],
                    }
                    if image_sources is not None and image_sources[item.image_id]
                    else {}
                ),
            }
            for item in snapshot.annotations
        ],
        include_images=False,
    )
    return root
