"""训练子进程的 stdout NDJSON 写入（分类器训练进程用；YOLO 训练进程在 `yolo_trainer._emit` 里有同样实现）。

协议（每行一个 JSON，UTF-8，见 docs/rpc.md「训练子进程协议」）：
`progress` / `log` / `report` / `done` / `error`。只依赖标准库。
"""

from __future__ import annotations

import json
import sys
from typing import Any


def emit(payload: dict[str, Any]) -> None:
    """写一行 NDJSON 到 stdout（UTF-8 字节，避免 Windows 管道用 locale 编码）。"""
    line = (json.dumps(payload, ensure_ascii=False) + "\n").encode("utf-8")
    buffer = getattr(sys.stdout, "buffer", None)
    if buffer is not None:
        buffer.write(line)
        buffer.flush()
    else:  # pragma: no cover - 被重定向到纯文本流时（测试/极端宿主）
        sys.stdout.write(line.decode("utf-8"))
        sys.stdout.flush()


def log(message: str) -> None:
    emit({"type": "log", "message": message})


def progress(epoch: int, epochs: int, metrics: dict[str, float]) -> None:
    emit({"type": "progress", "epoch": epoch, "epochs": epochs, "metrics": metrics})
