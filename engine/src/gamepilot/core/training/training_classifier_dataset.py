"""分类器数据集导出：整帧 JPEG + `samples.json`（框用原图像素坐标，带 train/val 划分）。

```
dataset/
  frames/f0001.jpg …       # 整帧，jpeg q=92（不预裁：训练期要对框做平移/缩放抖动，需要框外上下文）
  samples.json             # {version, classes, frames[], boxes[], split{}}
```

画面/类别扫描与过滤复用 `training_dataset`；切分默认按来源组（`training_split`），同一帧的框一定在同一侧。
"""

from __future__ import annotations

import json
import os
import time
from collections.abc import Mapping, Sequence
from typing import Any

import cv2

from ..image_codec import read_image_file
from . import training_dataset as dataset
from . import training_split

SAMPLES_VERSION = 1
#: 任一类别框数少于它 = 软提示（仍可训练，指标仅供参考）
SOFT_MIN_BOXES = 20
#: 类别数 <2 或任一类别框数少于它 = 硬 blocker
HARD_MIN_BOXES = 5
MIN_CLASSES = 2


def classifier_blockers(box_counts: Mapping[str, int]) -> tuple[list[str], list[str]]:
    """`(软提示, 硬 blocker)`，按框数口径（分类器的样本是框，不是画面）。"""
    soft: list[str] = []
    hard: list[str] = []
    if len(box_counts) < MIN_CLASSES:
        hard.append("分类器至少需要 2 个类别")
    for label in sorted(box_counts):
        count = box_counts[label]
        if count < HARD_MIN_BOXES:
            hard.append(f"类别「{label}」只有 {count} 个框（至少 {HARD_MIN_BOXES} 个）")
        elif count < SOFT_MIN_BOXES:
            soft.append(f"类别「{label}」只有 {count} 个框（建议 ≥{SOFT_MIN_BOXES}）")
    return soft, hard


def pixel_rect(rect: Sequence[float], width: int, height: int) -> list[int]:
    """归一化 `[x,y,w,h]` → 原图像素整数 `[x,y,w,h]`，夹到图内且宽高 ≥1。"""
    x = min(width - 1, max(0, round(rect[0] * width)))
    y = min(height - 1, max(0, round(rect[1] * height)))
    w = min(width - x, max(1, round(rect[2] * width)))
    h = min(height - y, max(1, round(rect[3] * height)))
    return [int(x), int(y), int(w), int(h)]


def export(
    root: str,
    target_dir: str,
    *,
    val_ratio: float = 0.2,
    jpeg_quality: int = 92,
    classes: Sequence[str] | None = None,
    sources: Sequence[str] | None = None,
    split_by: str = "group",
    seed: int = 1234,
) -> dict[str, Any]:
    """导出分类器数据集；返回统计（images/boxes/classes/groups/split/warnings…）。"""
    if split_by not in ("frame", "group"):
        raise ValueError("splitBy 只能是 frame / group")
    if not 1 <= jpeg_quality <= 100:
        raise ValueError("jpeg_quality 必须在 1..100 之间")
    target = dataset._validate_target(target_dir)
    scan = dataset._scan(root)
    if not scan.examples:
        raise ValueError("没有可导出的训练数据（请先保存训练标注）")
    dataset._filter_examples(scan, classes, sources)
    if not scan.examples:
        raise ValueError("筛选后没有可导出的训练数据（检查类别/数据来源选择）")
    labels = sorted({example.label for example in scan.examples})
    if len(labels) < MIN_CLASSES:
        raise ValueError("分类器至少需要 2 个类别")

    groups = dataset._ordered_image_groups(scan)
    if split_by == "group":
        result = training_split.split_by_group(dataset._split_units(groups), val_ratio, seed=seed)
        assignment, split_info = result.assignment, result.summary()
        for warning in result.warnings:
            scan.warn(warning)
    else:
        assignment = dataset._split_frames(groups, labels, val_ratio=val_ratio)
        split_info = {"by": "frame", "trainGroups": [], "valGroups": [], "fallback": None}

    os.makedirs(os.path.join(target, "frames"), exist_ok=True)
    warnings = list(scan.warnings)
    frames: list[dict[str, Any]] = []
    boxes: list[dict[str, Any]] = []
    options = [int(cv2.IMWRITE_JPEG_QUALITY), int(jpeg_quality)]
    for key, examples in groups:
        image = read_image_file(examples[0].template, cv2.IMREAD_COLOR)
        if image is None:
            shown = dataset._display(scan.root, examples[0].template)
            warnings.append(f"示例图片读取失败，已跳过（{len(examples)} 个框）：{shown}")
            continue
        frame_id = f"f{len(frames) + 1:04d}"
        relative = f"frames/{frame_id}.jpg"
        if not dataset._write_export_image(os.path.join(target, "frames", f"{frame_id}.jpg"), image, options):
            warnings.append(f"示例图片写入失败，已跳过：{dataset._display(scan.root, examples[0].template)}")
            continue
        height, width = image.shape[:2]
        split = assignment.get(key, "train")
        indexes = [example.frame_index for example in examples if example.frame_index is not None]
        frames.append(
            {
                "id": frame_id,
                "file": relative,
                "width": int(width),
                "height": int(height),
                "group": dataset._group_of(examples[0]),
                "frameIndex": min(indexes) if indexes else None,
                "split": split,
            }
        )
        for example in examples:
            boxes.append(
                {
                    "frame": frame_id,
                    "label": example.label,
                    "rect": pixel_rect(example.rect, int(width), int(height)),
                    "split": split,
                }
            )
    if not boxes:
        raise ValueError("所有训练图片都读取失败，没有可导出的框")

    per_class = {label: {"label": label, "images": 0, "boxes": 0, "train": 0, "val": 0} for label in labels}
    seen_frames: dict[str, set[str]] = {label: set() for label in labels}
    for box in boxes:
        stats = per_class[box["label"]]
        stats["boxes"] += 1
        stats[box["split"]] += 1
        seen_frames[box["label"]].add(box["frame"])
    for label in labels:
        per_class[label]["images"] = len(seen_frames[label])
    train_frames = sum(frame["split"] == "train" for frame in frames)
    val_frames = len(frames) - train_frames
    if not val_frames:
        warnings.append("验证集为空：没有来源可划分，指标无法评估")
    no_val = [label for label in labels if per_class[label]["boxes"] and not per_class[label]["val"]]
    if val_frames and no_val:
        warnings.append(f"类别 {'/'.join(no_val)} 在验证集中没有样本，未计入每类准确率")
    no_train = [label for label in labels if not per_class[label]["train"]]
    if no_train:
        warnings.append(f"类别 {'/'.join(no_train)} 没有训练样本，模型无法学会它们")

    document = {
        "version": SAMPLES_VERSION,
        "classes": labels,
        "frames": [{key: value for key, value in frame.items() if key != "split"} for frame in frames],
        "boxes": boxes,
        "split": {**split_info, "warnings": list(warnings)},
    }
    with open(os.path.join(target, "samples.json"), "w", encoding="utf-8") as handle:
        json.dump(document, handle, ensure_ascii=False)
    group_count = len({frame["group"] for frame in frames})
    return {
        "dir": target,
        "classes": [per_class[label] for label in labels],
        "images": len(frames),
        "boxes": len(boxes),
        "train": train_frames,
        "val": val_frames,
        "trainBoxes": sum(box["split"] == "train" for box in boxes),
        "valBoxes": sum(box["split"] == "val" for box in boxes),
        "groups": group_count,
        "split": split_info,
        "warnings": warnings,
        "generatedAt": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
    }
