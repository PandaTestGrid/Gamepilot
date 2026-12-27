"""YOLO 训练进程：读 job.json → ultralytics 训练 → stdout 写 NDJSON 进度 → 保存 best.pt。

**在独立子进程里跑**（引擎 venv 是 Python 3.11，训练依赖在宿主的 ultralytics venv / 训练版组件里）。
本模块只 import 标准库；`torch` / `ultralytics` 在 `run()` 里延迟 import，import 失败会以
`{"type":"error"}` 行报告而不是直接崩掉，父进程（`core/training/training_jobs.py`）据此走 failed。

stdout 协议（每行一个 JSON 对象，UTF-8）：
- `{"type": "progress", "epoch": n, "epochs": N, "metrics": {"mAP50": …, "mAP50_95": …, "precision": …, "recall": …}}`
  （metrics 缺的键省略）；
- `{"type": "done", "model": "<best.pt 绝对路径>"}`；
- `{"type": "error", "message": "…"}` 并 exit 1。

job.json（由 `training_jobs` 生成）：
`{dataset, base, epochs, imgsz, batch, device, name, classes, out, modelsDir, variant}`
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Any

#: 没给 base 时的默认权重（ultralytics 会在需要时自动下载）
DEFAULT_BASE = "yolo11n.pt"


def _emit(payload: dict[str, Any]) -> None:
    """写一行 NDJSON 到 stdout（UTF-8 字节，避免 Windows 管道用 locale 编码）。"""
    line = (json.dumps(payload, ensure_ascii=False) + "\n").encode("utf-8")
    buffer = getattr(sys.stdout, "buffer", None)
    if buffer is not None:
        buffer.write(line)
        buffer.flush()
    else:  # pragma: no cover - 被重定向到纯文本流时（测试/极端宿主）
        sys.stdout.write(line.decode("utf-8"))
        sys.stdout.flush()


def _as_float(value: object) -> float | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    return float(value)


def _losses_from_trainer(trainer: Any) -> dict[str, float]:
    """训练 loss：ultralytics 的 `on_fit_epoch_end` 里 `trainer.metrics` 只有验证指标，
    训练 loss 在 `trainer.tloss` / `trainer.label_loss_items()` 里（不同版本位置不同，都兜住）。"""
    raw: dict[str, Any] = {}
    tloss = getattr(trainer, "tloss", None)
    label_loss_items = getattr(trainer, "label_loss_items", None)
    if callable(label_loss_items) and tloss is not None:
        try:
            items = label_loss_items(tloss)
        except Exception:  # pragma: no cover - 老版本签名不同
            items = None
        if isinstance(items, dict):
            raw = items
    if not raw and tloss is not None:
        try:
            values = [float(value) for value in tloss]
        except Exception:  # pragma: no cover - tloss 不是可迭代标量序列
            values = []
        raw = dict(zip(("train/box_loss", "train/cls_loss", "train/dfl_loss"), values, strict=False))
    losses: dict[str, float] = {}
    for name, key in (("box_loss", "train/box_loss"), ("cls_loss", "train/cls_loss"), ("dfl_loss", "train/dfl_loss")):
        value = _as_float(raw.get(key))
        if value is not None:
            losses[name] = round(value, 4)
    return losses


def _metrics_from(trainer: Any) -> dict[str, float]:
    """从 ultralytics trainer 的 results_dict 里挑常用指标 + 训练 loss（缺失键不输出）。"""
    raw = getattr(trainer, "metrics", None)
    metrics: dict[str, float] = {}
    if isinstance(raw, dict):
        keys = {
            "mAP50": ("metrics/mAP50(B)", "metrics/mAP50"),
            "mAP50_95": ("metrics/mAP50-95(B)", "metrics/mAP50_95"),
            "precision": ("metrics/precision(B)", "metrics/precision"),
            "recall": ("metrics/recall(B)", "metrics/recall"),
            # 有些版本 results_dict 里也带 train/box_loss 等；有就直接用
            "box_loss": ("train/box_loss",),
            "cls_loss": ("train/cls_loss",),
            "dfl_loss": ("train/dfl_loss",),
        }
        for name, candidates in keys.items():
            for key in candidates:
                value = _as_float(raw.get(key))
                if value is not None:
                    metrics[name] = round(value, 4)
                    break
    if not any(name in metrics for name in ("box_loss", "cls_loss", "dfl_loss")):
        metrics.update(_losses_from_trainer(trainer))
    if any(name in metrics for name in ("box_loss", "cls_loss", "dfl_loss")):
        total_loss = sum(metrics[name] for name in ("box_loss", "cls_loss", "dfl_loss") if name in metrics)
        metrics["loss"] = round(total_loss, 4)
    return metrics


def _resolve_device(device: str) -> str:
    """`auto` → 有 CUDA 用 "0"，否则 "cpu"；显式 `cpu`/`cuda` 原样（ultralytics 认）。"""
    wanted = (device or "auto").strip().lower()
    if wanted in ("", "auto"):
        try:
            import torch
        except Exception:  # pragma: no cover - 宿主没装 torch 时会在 import 阶段报错
            return "cpu"
        return "0" if bool(torch.cuda.is_available()) else "cpu"
    if wanted.startswith("cuda"):
        return wanted.replace("cuda:", "") or "0" if wanted != "cuda" else "0"
    return wanted


def _best_path(model: Any, out_dir: Path, name: str) -> Path:
    """训练结束后 best.pt 的位置：优先 trainer.best，退回 save_dir/weights/best.pt。"""
    trainer = getattr(model, "trainer", None)
    best = getattr(trainer, "best", None) if trainer is not None else None
    if isinstance(best, (str, Path)):
        candidate = Path(best)
        if candidate.is_file():
            return candidate.resolve()
    save_dir = getattr(trainer, "save_dir", None) if trainer is not None else None
    base = Path(save_dir) if isinstance(save_dir, (str, Path)) else out_dir / name
    return (base / "weights" / "best.pt").resolve()


def run(job: dict[str, Any]) -> str:
    """执行一次训练，返回 best.pt 路径；进度通过 `_emit` 写 stdout。"""
    from ultralytics import YOLO  # 只剩延迟 import：宿主环境负责提供

    dataset = Path(str(job.get("dataset") or "")).resolve()
    data_yaml = dataset / "data.yaml"
    if not data_yaml.is_file():
        raise ValueError(f"训练数据集缺少 data.yaml: {data_yaml}")
    out_dir = Path(str(job.get("out") or (dataset.parent / "output"))).resolve()
    name = str(job.get("name") or "train").strip() or "train"
    epochs = int(job.get("epochs") or 100)
    imgsz = int(job.get("imgsz") or 640)
    batch = int(job.get("batch") or 8)
    base = str(job.get("base") or DEFAULT_BASE).strip() or DEFAULT_BASE
    device = _resolve_device(str(job.get("device") or "auto"))

    model = YOLO(base)

    def on_epoch_end(trainer: Any) -> None:
        total = int(getattr(trainer, "epochs", epochs) or epochs)
        epoch = min(total, int(getattr(trainer, "epoch", 0) or 0) + 1)
        _emit({"type": "progress", "epoch": epoch, "epochs": total, "metrics": _metrics_from(trainer)})

    model.add_callback("on_fit_epoch_end", on_epoch_end)
    _emit({"type": "progress", "epoch": 0, "epochs": epochs, "metrics": {}})
    model.train(
        data=str(data_yaml),
        epochs=epochs,
        imgsz=imgsz,
        batch=batch,
        device=device,
        workers=0,  # 容器/冻结态稳定性优先（也避免 Windows spawn 重入入口）
        plots=False,
        project=str(out_dir),
        name=name,
        exist_ok=True,
        verbose=False,
    )
    best = _best_path(model, out_dir, name)
    if not best.is_file():
        raise RuntimeError(f"训练结束但没有找到 best.pt: {best}")
    return str(best)


def main(argv: list[str] | None = None) -> int:
    """命令入口：`--job <job.json>`；成功 0，失败（已写 error 行）1。"""
    parser = argparse.ArgumentParser(description="GamePilot YOLO 训练进程")
    # Accept the component dispatch flag for compatibility with previously built launchers.
    parser.add_argument("--train", action="store_true", help=argparse.SUPPRESS)
    parser.add_argument("--job", required=True, help="job.json 路径")
    args = parser.parse_args(sys.argv[1:] if argv is None else argv)
    try:
        with open(args.job, encoding="utf-8") as handle:
            job = json.load(handle)
        if not isinstance(job, dict):
            raise ValueError("job.json 必须是对象")
        best = run(job)
    except Exception as error:
        _emit({"type": "error", "message": f"{type(error).__name__}: {error}"})
        return 1
    _emit({"type": "done", "model": best})
    return 0


if __name__ == "__main__":  # pragma: no cover - 由入口脚本/组件调用
    raise SystemExit(main())
