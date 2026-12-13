"""合成分类器数据集（测试用）：3 类图案，两个「来源录像」组，直接写成 `samples.json` + `frames/`。

类 `a` 红色实心方块、`b` 绿色竖条纹、`c` 蓝色圆；框 40×120（竖条，宽高比 0.33 → auto 选 32×96），
背景是随机噪声，位置随机。`train-rec` 组做训练，`val-rec` 组做验证。
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import cv2
import numpy as np

CLASSES = ["a", "b", "c"]
FRAME_SIZE = (320, 240)  # 宽, 高
BOX = (40, 120)


def draw(canvas: np.ndarray, label: int, x: int, y: int, w: int, h: int) -> None:
    if label == 0:
        canvas[y : y + h, x : x + w] = (40, 40, 220)  # BGR 红
    elif label == 1:
        canvas[y : y + h, x : x + w] = (30, 30, 30)
        for column in range(x, x + w, 8):
            canvas[y : y + h, column : column + 4] = (60, 200, 60)
    else:
        canvas[y : y + h, x : x + w] = (200, 200, 200)
        cv2.circle(canvas, (x + w // 2, y + h // 2), w // 2 - 3, (220, 60, 60), -1)


def write_dataset(
    target: Path,
    *,
    train_frames: int = 12,
    val_frames: int = 4,
    seed: int = 0,
    fallback: str | None = None,
    val_groups: list[str] | None = None,
) -> dict[str, Any]:
    """写 `target/frames/*.jpg` 与 `target/samples.json`，返回 samples 文档。"""
    rng = np.random.default_rng(seed)
    (target / "frames").mkdir(parents=True, exist_ok=True)
    width, height = FRAME_SIZE
    frames: list[dict[str, Any]] = []
    boxes: list[dict[str, Any]] = []
    for group, count, split in (("rec:train-rec", train_frames, "train"), ("rec:val-rec", val_frames, "val")):
        for _ in range(count):
            frame_id = f"f{len(frames) + 1:04d}"
            canvas = rng.integers(60, 140, (height, width, 3)).astype(np.uint8)
            slots = [(20, 40), (130, 70), (240, 30)]
            order = rng.permutation(3)
            for slot, label in zip(slots, order, strict=True):
                x, y = slot[0] + int(rng.integers(-5, 6)), slot[1] + int(rng.integers(-5, 6))
                draw(canvas, int(label), x, y, *BOX)
                boxes.append({"frame": frame_id, "label": CLASSES[int(label)], "rect": [x, y, *BOX], "split": split})
            cv2.imwrite(str(target / "frames" / f"{frame_id}.jpg"), canvas, [int(cv2.IMWRITE_JPEG_QUALITY), 92])
            frames.append(
                {
                    "id": frame_id,
                    "file": f"frames/{frame_id}.jpg",
                    "width": width,
                    "height": height,
                    "group": group,
                    "frameIndex": len(frames),
                }
            )
    document = {
        "version": 1,
        "classes": CLASSES,
        "frames": frames,
        "boxes": boxes,
        "split": {
            "by": "group",
            "trainGroups": ["rec:train-rec"],
            "valGroups": val_groups if val_groups is not None else ["rec:val-rec"],
            "fallback": fallback,
            "warnings": [],
        },
    }
    (target / "samples.json").write_text(json.dumps(document, ensure_ascii=False), encoding="utf-8")
    return document
