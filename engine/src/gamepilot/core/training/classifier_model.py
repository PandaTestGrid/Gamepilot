"""分类器网络（TinyCnn）与 ONNX 导出。

`torch` 只在 `build_model` / `export_onnx` 里延迟 import：本模块的常量与 `expected_params`
是纯 Python，可以在没有 torch 的引擎 venv 里单测。

结构（设计 §2.4.3）：`[Conv3×3(无偏置) → BN → ReLU → MaxPool2] × 4`，通道 `in→16→32→64→96`，
`AdaptiveAvgPool(1) → Flatten → Dropout(0.2) → Linear(96→C)`。输入 float32 `[N,C,H,W]`、
取值 0–1，`(x-0.5)/0.25` 的归一化写在模型第一步，所以引擎侧只需缩放与 `/255`。
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

ARCH = "tinycnn-v1"
CHANNELS = (16, 32, 64, 96)
OPSET = 17
INPUT_NAME = "input"
OUTPUT_NAME = "logits"
NORM_MEAN = 0.5
NORM_STD = 0.25
DROPOUT = 0.2


def expected_params(num_classes: int, in_channels: int = 3) -> int:
    """理论参数量（`C=15, in=3` → 80 639）；与 `build_model` 的可训练参数数一致。"""
    total = 0
    previous = in_channels
    for channels in CHANNELS:
        total += previous * channels * 9  # Conv3×3，无偏置
        total += 2 * channels  # BN weight + bias
        previous = channels
    return total + previous * num_classes + num_classes


def build_model(num_classes: int, in_channels: int = 3) -> Any:
    """构造 `TinyCnn`（torch.nn.Module）。"""
    if num_classes < 2:
        raise ValueError("分类器至少需要 2 个类别")
    if in_channels not in (1, 3):
        raise ValueError("in_channels 只能是 1 或 3")
    from torch import nn

    class TinyCnn(nn.Module):
        def __init__(self) -> None:
            super().__init__()
            blocks: list[Any] = []
            previous = in_channels
            for channels in CHANNELS:
                blocks += [
                    nn.Conv2d(previous, channels, 3, padding=1, bias=False),
                    nn.BatchNorm2d(channels),
                    nn.ReLU(inplace=True),
                    nn.MaxPool2d(2),
                ]
                previous = channels
            self.features = nn.Sequential(*blocks)
            self.pool = nn.AdaptiveAvgPool2d(1)
            self.dropout = nn.Dropout(DROPOUT)
            self.head = nn.Linear(previous, num_classes)

        def forward(self, x: Any) -> Any:
            x = (x - NORM_MEAN) / NORM_STD
            x = self.pool(self.features(x)).flatten(1)
            return self.head(self.dropout(x))

    return TinyCnn()


def count_params(model: Any) -> int:
    return int(sum(parameter.numel() for parameter in model.parameters() if parameter.requires_grad))


def export_onnx(model: Any, path: str | Path, input_size: tuple[int, int], in_channels: int = 3) -> int:
    """导出 ONNX（opset 17，batch 动态）；返回文件字节数。

    必须显式 `dynamo=False`：torch 2.14 默认的新导出器依赖 `onnxscript`，训练 venv 没有。
    """
    import warnings

    import torch

    width, height = input_size
    model.eval()
    dummy = torch.zeros(1, in_channels, height, width, dtype=torch.float32)
    target = Path(path)
    target.parent.mkdir(parents=True, exist_ok=True)
    with torch.no_grad(), warnings.catch_warnings():
        # torch ≥2.9 对旧导出器（dynamo=False）发 DeprecationWarning；这里是刻意选择（新导出器依赖 onnxscript）
        warnings.simplefilter("ignore", DeprecationWarning)
        torch.onnx.export(
            model,
            dummy,
            str(target),
            opset_version=OPSET,
            dynamo=False,
            input_names=[INPUT_NAME],
            output_names=[OUTPUT_NAME],
            dynamic_axes={INPUT_NAME: {0: "batch"}, OUTPUT_NAME: {0: "batch"}},
        )
    return target.stat().st_size
