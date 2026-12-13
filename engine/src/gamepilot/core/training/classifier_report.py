"""分类器训练报告的纯数学：混淆矩阵 / 每类指标 / 窗口尺寸统计 / 输入尺寸自动选择。

只依赖 numpy（无 torch），可以在引擎 venv 里单测。矩阵约定：行 = 真实，列 = 预测。
"""

from __future__ import annotations

import math
from collections.abc import Sequence
from typing import Any

import numpy as np

#: 候选输入尺寸 `(宽, 高)`；与 `classifier_registry.INPUT_SIZES` 一致
INPUT_SIZES: tuple[tuple[int, int], ...] = ((48, 48), (32, 96), (64, 64), (96, 32))
#: 验证集里支持数少于它的类别标 `lowSupport`
LOW_SUPPORT = 5


def resolve_input_size(requested: object, sizes: Sequence[tuple[float, float]]) -> tuple[int, int]:
    """`'auto'` → 取框宽高比中位数 r，在候选里选 `|log r − log(w'/h')|` 最小的（并列取像素少的）。"""
    if isinstance(requested, (list, tuple)) and len(requested) == 2:
        size = (int(requested[0]), int(requested[1]))
        if size not in INPUT_SIZES:
            raise ValueError(f"inputSize 只能是 {list(INPUT_SIZES)} 或 'auto'")
        return size
    if requested not in (None, "auto"):
        raise ValueError(f"inputSize 只能是 {list(INPUT_SIZES)} 或 'auto'")
    ratios = [width / height for width, height in sizes if width > 0 and height > 0]
    if not ratios:
        return INPUT_SIZES[0]
    ratio = float(np.median(ratios))
    return min(INPUT_SIZES, key=lambda size: (abs(math.log(ratio) - math.log(size[0] / size[1])), size[0] * size[1]))


def window_stats(sizes: Sequence[tuple[float, float]]) -> dict[str, Any]:
    """训练框原图像素尺寸统计：`{median, p10, p90, aspect}`（宽、高分别取分位数；aspect = 宽高比中位数）。"""
    if not sizes:
        return {"median": [0, 0], "p10": [0, 0], "p90": [0, 0], "aspect": 0.0}
    array = np.asarray(sizes, dtype=np.float64)

    def at(q: float) -> list[int]:
        return [round(float(value)) for value in np.percentile(array, q, axis=0)]

    aspect = float(np.median(array[:, 0] / np.maximum(array[:, 1], 1e-9)))
    return {"median": at(50), "p10": at(10), "p90": at(90), "aspect": round(aspect, 2)}


def confusion_matrix(truth: Sequence[int], predicted: Sequence[int], count: int) -> list[list[int]]:
    """`count × count` 整数矩阵（行 = 真实，列 = 预测）。"""
    if len(truth) != len(predicted):
        raise ValueError("truth 与 predicted 长度不一致")
    matrix = np.zeros((count, count), dtype=np.int64)
    for actual, guess in zip(truth, predicted, strict=True):
        if not (0 <= actual < count and 0 <= guess < count):
            raise ValueError("类别下标越界")
        matrix[actual, guess] += 1
    return matrix.tolist()


def per_class(labels: Sequence[str], matrix: Sequence[Sequence[int]]) -> list[dict[str, Any]]:
    """每类 `{label, support, correct, accuracy, precision, recall, lowSupport}`；support=0 → accuracy/recall None。"""
    array = np.asarray(matrix, dtype=np.int64)
    rows: list[dict[str, Any]] = []
    for index, label in enumerate(labels):
        support = int(array[index].sum())
        correct = int(array[index, index])
        predicted = int(array[:, index].sum())
        recall = correct / support if support else None
        rows.append(
            {
                "label": label,
                "support": support,
                "correct": correct,
                "accuracy": round(recall, 4) if recall is not None else None,
                "precision": round(correct / predicted, 4) if predicted else None,
                "recall": round(recall, 4) if recall is not None else None,
                "lowSupport": support < LOW_SUPPORT,
            }
        )
    return rows


def overall(matrix: Sequence[Sequence[int]]) -> tuple[float | None, float | None]:
    """`(accuracy, macroF1)`：只统计有支持样本的类；没有任何验证样本 → `(None, None)`。"""
    array = np.asarray(matrix, dtype=np.int64)
    total = int(array.sum())
    if not total:
        return None, None
    accuracy = float(np.trace(array)) / total
    scores: list[float] = []
    for index in range(len(array)):
        support = int(array[index].sum())
        if not support:
            continue
        correct = int(array[index, index])
        predicted = int(array[:, index].sum())
        precision = correct / predicted if predicted else 0.0
        recall = correct / support
        scores.append(2 * precision * recall / (precision + recall) if precision + recall else 0.0)
    return round(accuracy, 4), round(float(np.mean(scores)), 4)


def build_report(
    *,
    classes: Sequence[str],
    input_size: tuple[int, int],
    color: str,
    pad: float,
    params: int,
    onnx_bytes: int,
    opset: int,
    epochs: int,
    train_samples: int,
    train_accuracy: float | None,
    val_truth: Sequence[int],
    val_predicted: Sequence[int],
    val_frames: int,
    val_groups: Sequence[str],
    window_sizes: Sequence[tuple[float, float]],
    split: dict[str, Any],
    warnings: Sequence[str] = (),
    infer_ms_per_100: float | None = None,
) -> dict[str, Any]:
    """最终报告（落盘 `<name>.report.json`，同时作为 `report` 事件）。"""
    matrix = confusion_matrix(val_truth, val_predicted, len(classes))
    accuracy, macro_f1 = overall(matrix)
    rows = per_class(classes, matrix)
    notes = list(warnings)
    if val_truth:
        missing = [row["label"] for row in rows if not row["support"]]
        if missing:
            text = f"类别 {'/'.join(missing)} 在验证集中没有样本，未计入每类准确率"
            if text not in notes:
                notes.append(text)
    return {
        "method": "classifier",
        "classes": list(classes),
        "inputSize": [input_size[0], input_size[1]],
        "color": color,
        "pad": pad,
        "params": params,
        "onnxBytes": onnx_bytes,
        "opset": opset,
        "epochs": epochs,
        "train": {
            "samples": train_samples,
            "accuracy": round(train_accuracy, 4) if train_accuracy is not None else None,
        },
        "val": {
            "samples": len(val_truth),
            "frames": val_frames,
            "groups": list(val_groups),
            "accuracy": accuracy,
            "macroF1": macro_f1,
        },
        "perClass": rows,
        "confusion": {"labels": list(classes), "matrix": matrix},
        "windowSize": window_stats(window_sizes),
        "split": split,
        "warnings": notes,
        "inferMsPer100": round(infer_ms_per_100, 2) if infer_ms_per_100 is not None else None,
    }
