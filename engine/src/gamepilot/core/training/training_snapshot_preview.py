"""Preview validated pooled annotations without PNG materialization or disk scans."""

from __future__ import annotations

from collections.abc import Sequence
from typing import Any

from . import training_dataset as dataset
from . import training_snapshot, training_snapshot_images


def preview(
    snapshot: training_snapshot.AnnotationSnapshot,
    *,
    classes: Sequence[str] | None = None,
    sources: Sequence[str] | None = None,
    sample_offset: int = 0,
    sample_limit: int = dataset.SAMPLE_LIMIT,
    image_sources: Sequence[dict[str, Any] | None] | None = None,
    method: str = "yolo",
) -> dict[str, Any]:
    name = training_snapshot.SOURCE_NAME
    scan = dataset._Scan(root=name)
    seen = set()
    for item in snapshot.annotations:
        identity = f"snapshot:{name}:{item.image_id}"
        key = (identity, item.label, item.rect)
        if key in seen:
            continue
        seen.add(key)
        scan.examples.append(dataset._Example(
            label=item.label, workflow=name, workflow_path=name,
            template=f"{name}/annotations/frame-{item.image_id}.png", rect=item.rect,
            image_hash=identity, image_identity=identity,
            group=training_snapshot.source_group(item.image_id, image_sources),
            frame_index=training_snapshot.source_frame_index(item.image_id, image_sources),
        ))
    scan.workflows.append(dataset._Workflow(name=name, path=name, examples=len(scan.examples)))
    referenced = {item.image_id for item in snapshot.annotations}
    image_ids = {f"{name}/annotations/frame-{index}.png": index for index in referenced}

    def thumbnail_for(path: str) -> dataset._SampleImage:
        return training_snapshot_images.inspect(snapshot.images[image_ids[path]])

    result = dataset._preview_scan(
        scan, classes=classes, sources=sources, sample_offset=sample_offset, sample_limit=sample_limit,
        thumbnail_for=thumbnail_for, method=method,
    )
    result["annotationSnapshot"] = True
    result["annotationFrameIdentity"] = True
    return result
