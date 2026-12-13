"""来源组传递（imageSources → materialize → scan）、分类器数据集导出、定位器合并导出、preview 的 groups / blockers。"""

from __future__ import annotations

import base64
import json
from pathlib import Path
from typing import Any

import cv2
import numpy as np
import pytest

from gamepilot.core.training import (
    training_classifier_dataset,
    training_dataset,
    training_snapshot,
    training_snapshot_preview,
)

WIDTH, HEIGHT = 200, 100


def _image(seed: int) -> str:
    rng = np.random.default_rng(seed)
    ok, encoded = cv2.imencode(".png", rng.integers(0, 255, (HEIGHT, WIDTH, 3)).astype(np.uint8))
    assert ok
    return "data:image/png;base64," + base64.b64encode(encoded).decode()


def _box(image_id: int, label: str, rect: list[float]) -> dict[str, Any]:
    return {"imageId": image_id, "label": label, "rect": rect, "width": WIDTH, "height": HEIGHT}


def _dataset(frames_per_group: dict[str, int], labels: tuple[str, ...] = ("a", "b"), per_frame: int = 3):
    """`{recordingId: 画面数}` → (快照, imageSources)。每张画面按轮转放 `per_frame` 个框。"""
    images: list[str] = []
    sources: list[dict[str, Any] | None] = []
    annotations: list[dict[str, Any]] = []
    for recording, count in frames_per_group.items():
        for frame in range(count):
            image_id = len(images)
            images.append(_image(image_id))
            sources.append({"recordingId": recording, "frameIndex": frame * 10} if recording else None)
            for slot in range(per_frame):
                label = labels[(image_id + slot) % len(labels)]
                annotations.append(_box(image_id, label, [0.1 + 0.2 * slot, 0.2, 0.15, 0.5]))
    snapshot = training_snapshot.parse({"images": images, "annotations": annotations})
    return snapshot, sources


def _root(tmp_path: Path, snapshot: Any, sources: Any) -> str:
    return training_snapshot.materialize(snapshot, str(tmp_path / "snapshot"), sources)


def test_materialize_writes_group_and_source_fields(tmp_path: Path) -> None:
    snapshot, sources = _dataset({"rec-a": 2, "": 1})
    root = _root(tmp_path, snapshot, sources)
    document = json.loads((Path(root) / "当前标注" / "annotations.json").read_text(encoding="utf-8"))
    entries = document["groups"]["当前标注"]
    by_image = {entry["snapshotImageId"]: entry for entry in entries}
    assert by_image[0]["group"] == "rec:rec-a" and by_image[0]["recordingId"] == "rec-a"
    assert by_image[1]["frameIndex"] == 10
    assert by_image[2]["group"] == "img:2" and "recordingId" not in by_image[2]
    scan = training_dataset._scan(root)
    assert {example.group for example in scan.examples} == {"rec:rec-a", "img:2"}
    assert {example.frame_index for example in scan.examples} == {0, 10, None}


def test_materialize_without_sources_groups_per_image(tmp_path: Path) -> None:
    snapshot, _ = _dataset({"": 2})
    scan = training_dataset._scan(training_snapshot.materialize(snapshot, str(tmp_path / "s")))
    assert {example.group for example in scan.examples} == {"img:0", "img:1"}


def test_materialize_rejects_length_mismatch(tmp_path: Path) -> None:
    snapshot, _ = _dataset({"r": 2})
    with pytest.raises(ValueError, match="一一对应"):
        training_snapshot.materialize(snapshot, str(tmp_path / "s"), [None])


def test_legacy_workspace_group_falls_back_to_workflow_name(tmp_path: Path) -> None:
    from gamepilot.core import workflow_annotations

    workflow_annotations.save(
        str(tmp_path / "flow-one"),
        "x",
        [
            {"image": _image(1), "label": "a", "rect": [0.1, 0.1, 0.2, 0.2]},
            {"image": _image(2), "label": "a", "rect": [0.1, 0.1, 0.2, 0.2], "recordingId": "r9", "frameIndex": 3},
        ],
    )
    scan = training_dataset._scan(str(tmp_path))
    assert {example.group for example in scan.examples} == {"wf:flow-one", "rec:r9"}


# --------------------------------------------------------------------------- #
# 分类器导出
# --------------------------------------------------------------------------- #


def test_classifier_export_layout_split_and_pixel_rects(tmp_path: Path) -> None:
    snapshot, sources = _dataset({"rec-train": 8, "rec-val": 3}, per_frame=4)
    root = _root(tmp_path, snapshot, sources)
    target = tmp_path / "ds"
    result = training_classifier_dataset.export(root, str(target), val_ratio=0.25)

    assert result["images"] == 11 and result["boxes"] == 44 and result["groups"] == 2
    assert result["split"]["by"] == "group" and result["split"]["fallback"] is None
    assert result["split"]["valGroups"] == ["rec:rec-val"]
    assert result["train"] == 8 and result["val"] == 3
    assert result["trainBoxes"] == 32 and result["valBoxes"] == 12
    assert [item["label"] for item in result["classes"]] == ["a", "b"]

    document = json.loads((target / "samples.json").read_text(encoding="utf-8"))
    assert document["version"] == 1 and document["classes"] == ["a", "b"]
    assert len(document["frames"]) == 11
    frame = document["frames"][0]
    assert frame["id"] == "f0001" and frame["file"] == "frames/f0001.jpg"
    assert (frame["width"], frame["height"]) == (WIDTH, HEIGHT)
    assert frame["group"].startswith("rec:") and isinstance(frame["frameIndex"], int)
    assert (target / "frames" / "f0001.jpg").is_file()
    assert document["split"]["valGroups"] == ["rec:rec-val"]
    # 同一帧的框同侧；val 框都来自 rec-val 帧
    frames = {item["id"]: item for item in document["frames"]}
    for box in document["boxes"]:
        assert (box["split"] == "val") == (frames[box["frame"]]["group"] == "rec:rec-val")
        x, y, w, h = box["rect"]
        assert all(isinstance(value, int) for value in box["rect"])
        assert 0 <= x < WIDTH and 0 <= y < HEIGHT and w >= 1 and h >= 1
        assert x + w <= WIDTH and y + h <= HEIGHT
    assert document["boxes"][0]["rect"] == [20, 20, 30, 50]  # 0.1*200, 0.2*100, 0.15*200, 0.5*100


def test_pixel_rect_clamps_and_rounds() -> None:
    assert training_classifier_dataset.pixel_rect([0.0, 0.0, 1.0, 1.0], 200, 100) == [0, 0, 200, 100]
    assert training_classifier_dataset.pixel_rect([0.999, 0.999, 0.5, 0.5], 200, 100) == [200 - 1, 100 - 1, 1, 1]
    assert training_classifier_dataset.pixel_rect([0.5, 0.5, 0.0001, 0.0001], 200, 100) == [100, 50, 1, 1]
    assert training_classifier_dataset.pixel_rect([0.1234, 0.5, 0.3333, 0.25], 200, 100) == [25, 50, 67, 25]


def test_classifier_export_warns_about_missing_val_classes(tmp_path: Path) -> None:
    # rec-val 里只有 a → val 缺 b
    images = [_image(index) for index in range(6)]
    annotations = []
    sources = []
    for index in range(6):
        annotations.append(_box(index, "a", [0.1, 0.1, 0.2, 0.3]))
        if index < 4:
            annotations.append(_box(index, "b", [0.5, 0.1, 0.2, 0.3]))
        sources.append({"recordingId": "tr" if index < 4 else "va", "frameIndex": index})
    root = _root(tmp_path, training_snapshot.parse({"images": images, "annotations": annotations}), sources)
    result = training_classifier_dataset.export(root, str(tmp_path / "ds"), val_ratio=0.3)
    assert result["split"]["valGroups"] == ["rec:va"]
    assert any("类别 b 在验证集中没有样本" in warning for warning in result["warnings"])


def test_classifier_export_single_recording_uses_frame_block(tmp_path: Path) -> None:
    snapshot, sources = _dataset({"only": 10})
    root = _root(tmp_path, snapshot, sources)
    result = training_classifier_dataset.export(root, str(tmp_path / "ds"), val_ratio=0.2)
    assert result["split"]["fallback"] == "frame-block"
    document = json.loads((tmp_path / "ds" / "samples.json").read_text(encoding="utf-8"))
    index_of = {frame["id"]: frame["frameIndex"] for frame in document["frames"]}
    val_indexes = {index_of[box["frame"]] for box in document["boxes"] if box["split"] == "val"}
    assert val_indexes == {80, 90}  # 帧序号最大的两帧（frameIndex = 画面序号 × 10）
    assert any("同一来源" in warning for warning in result["warnings"])


def test_classifier_export_without_sources_splits_per_image(tmp_path: Path) -> None:
    snapshot, _ = _dataset({"": 10}, per_frame=4)
    root = training_snapshot.materialize(snapshot, str(tmp_path / "snapshot"))
    result = training_classifier_dataset.export(root, str(tmp_path / "ds"), val_ratio=0.2)
    assert result["split"]["fallback"] == "image"
    assert result["val"] >= 1 and result["train"] >= 1
    assert any("没有来源录像" in warning for warning in result["warnings"])


def test_classifier_export_split_by_frame_and_filters(tmp_path: Path) -> None:
    snapshot, sources = _dataset({"r1": 5, "r2": 5}, labels=("a", "b", "c"))
    root = _root(tmp_path, snapshot, sources)
    result = training_classifier_dataset.export(
        root, str(tmp_path / "ds"), classes=["a", "b"], split_by="frame", val_ratio=0.2
    )
    assert [item["label"] for item in result["classes"]] == ["a", "b"]
    assert result["split"] == {"by": "frame", "trainGroups": [], "valGroups": [], "fallback": None}
    with pytest.raises(ValueError, match="至少需要 2 个类别"):
        training_classifier_dataset.export(root, str(tmp_path / "ds2"), classes=["a"])
    with pytest.raises(ValueError, match="splitBy"):
        training_classifier_dataset.export(root, str(tmp_path / "ds3"), split_by="nope")


def test_classifier_blockers() -> None:
    soft, hard = training_classifier_dataset.classifier_blockers({"a": 100, "b": 19, "c": 4})
    assert hard == ["类别「c」只有 4 个框（至少 5 个）"]
    assert soft == ["类别「b」只有 19 个框（建议 ≥20）"]
    assert training_classifier_dataset.classifier_blockers({"a": 50, "b": 50}) == ([], [])
    assert training_classifier_dataset.classifier_blockers({"a": 50})[1] == ["分类器至少需要 2 个类别"]


# --------------------------------------------------------------------------- #
# preview
# --------------------------------------------------------------------------- #


def test_preview_returns_groups_for_both_methods(tmp_path: Path) -> None:
    snapshot, sources = _dataset({"r1": 3, "r2": 2, "": 1}, per_frame=2)
    result = training_snapshot_preview.preview(snapshot, image_sources=sources)
    assert result["groups"] == [
        {"id": "img:5", "images": 1, "boxes": 2},
        {"id": "rec:r1", "images": 3, "boxes": 6},
        {"id": "rec:r2", "images": 2, "boxes": 4},
    ]
    # yolo 口径不变：每类 <20 张画面是软 blocker
    assert result["ready"] is False and result["hardBlockers"] == []
    assert all("张画面" in item for item in result["blockers"])
    without = training_snapshot_preview.preview(snapshot)
    assert [item["id"] for item in without["groups"]] == [f"img:{index}" for index in range(6)]


def test_preview_classifier_blockers_count_boxes(tmp_path: Path) -> None:
    snapshot, sources = _dataset({"r1": 8, "r2": 8}, per_frame=2)  # 每类 16 个框：软提示
    soft = training_snapshot_preview.preview(snapshot, image_sources=sources, method="classifier")
    assert soft["ready"] is True and soft["hardBlockers"] == []
    assert soft["blockers"] and all("个框" in item and "建议" in item for item in soft["blockers"])

    tiny, tiny_sources = _dataset({"r1": 2}, per_frame=2)  # 每类 2 个框：硬 blocker
    hard = training_snapshot_preview.preview(tiny, image_sources=tiny_sources, method="classifier")
    assert hard["ready"] is False
    assert hard["hardBlockers"] and all("至少" in item for item in hard["hardBlockers"])

    one_class, one_sources = _dataset({"r1": 30}, labels=("a",), per_frame=2)
    single = training_snapshot_preview.preview(one_class, image_sources=one_sources, method="classifier")
    assert single["ready"] is False and "分类器至少需要 2 个类别" in single["hardBlockers"]


# --------------------------------------------------------------------------- #
# 定位器：合并导出 / 按组切分的 yolo 导出
# --------------------------------------------------------------------------- #


def test_merge_label_exports_single_class_and_dedups(tmp_path: Path) -> None:
    images = [_image(1), _image(2)]
    annotations = [
        _box(0, "a", [0.1, 0.1, 0.2, 0.3]),
        _box(0, "b", [0.1, 0.1, 0.2, 0.3]),  # 同一个框被标成两个类 → 合并后去重
        _box(0, "b", [0.5, 0.1, 0.2, 0.3]),
        _box(1, "c", [0.3, 0.3, 0.2, 0.2]),
    ]
    root = training_snapshot.materialize(training_snapshot.parse({"images": images, "annotations": annotations}), str(tmp_path / "s"))
    target = tmp_path / "ds"
    result = training_dataset.export(root, str(target), merge_label="目标")
    assert [item["label"] for item in result["classes"]] == ["目标"]
    assert result["boxes"] == 3
    assert result["mergedFrom"] == ["a", "b", "c"]
    yaml = (target / "data.yaml").read_text(encoding="utf-8")
    assert '0: "目标"' in yaml and "1:" not in yaml
    label_files = list((target / "labels").rglob("*.txt"))
    rows = [line.split()[0] for path in label_files for line in path.read_text().splitlines()]
    assert rows == ["0"] * 3
    meta = json.loads((target / "meta.json").read_text(encoding="utf-8"))
    assert meta["mergedFrom"] == ["a", "b", "c"] and [c["label"] for c in meta["classes"]] == ["目标"]


def test_merge_label_respects_class_filter_before_merging(tmp_path: Path) -> None:
    snapshot, sources = _dataset({"r1": 3, "r2": 3}, labels=("a", "b", "c"), per_frame=3)
    root = _root(tmp_path, snapshot, sources)
    full = training_dataset.export(root, str(tmp_path / "all"), merge_label="目标")
    subset = training_dataset.export(root, str(tmp_path / "sub"), merge_label="目标", classes=["a"])
    assert subset["mergedFrom"] == ["a"] and subset["boxes"] < full["boxes"]


def test_yolo_export_split_by_group(tmp_path: Path) -> None:
    snapshot, sources = _dataset({"big": 8, "small": 2}, per_frame=3)
    root = _root(tmp_path, snapshot, sources)
    result = training_dataset.export(root, str(tmp_path / "ds"), split_by="group", val_ratio=0.2)
    assert result["split"]["valGroups"] == ["rec:small"] and result["val"] == 2
    with pytest.raises(ValueError, match="split_by"):
        training_dataset.export(root, str(tmp_path / "bad"), split_by="x")
    plain = training_dataset.export(root, str(tmp_path / "plain"))
    assert "split" not in plain and "mergedFrom" not in plain
