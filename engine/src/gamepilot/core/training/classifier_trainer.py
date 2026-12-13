"""分类器训练进程：读 job.json → 小 CNN 训练 → 导出 ONNX → stdout 写 NDJSON（progress/log/report/done/error）。

在训练 venv 里跑（torch / numpy / cv2 / onnx）；本模块顶层只 import 标准库，重依赖在 `run()` 里延迟 import，
缺包时先做预检并给出可复制的安装命令（`<python> -m pip install onnx`）。
入口脚本 `packaging/yolo_train_entry.py` 按 `job.json.method == "classifier"` 分发到 `main`。

流程（设计 §2.4.4）：载入整帧 → 每个框切「外扩 50% 上下文」画布缓存 → AdamW + 余弦退火 +
`1/√频数` 加权采样 → 每 epoch 发 `progress` → **导出最后一个 epoch 的权重**（不用验证集挑 epoch）→
ONNX（opset 17，`dynamo=False`）→ 有 onnxruntime 时做导出一致性校验 → `report` → `done`。
"""

from __future__ import annotations

import argparse
import importlib.util
import json
import os
import sys
import time
from pathlib import Path
from typing import Any

from . import trainer_protocol as proto

#: 预检的包：(import 名, pip 名)
REQUIRED_PACKAGES = (("torch", "torch"), ("numpy", "numpy"), ("cv2", "opencv-python"), ("onnx", "onnx"))
ARCH = "tinycnn-v1"
EVAL_BATCH = 256
PARITY_SAMPLES = 8
PARITY_TOLERANCE = 1e-3


class TrainerError(Exception):
    """可直接展示给用户的训练失败（不加异常类型前缀）。"""


def missing_packages(find_spec: Any = importlib.util.find_spec) -> list[tuple[str, str]]:
    missing: list[tuple[str, str]] = []
    for module, package in REQUIRED_PACKAGES:
        try:
            found = find_spec(module) is not None
        except (ImportError, ValueError):
            found = False
        if not found:
            missing.append((module, package))
    return missing


def preflight_message(missing: list[tuple[str, str]], python: str | None = None) -> str:
    """缺包的中文错误，含可直接复制的安装命令。"""
    names = " ".join(package for _, package in missing)
    return (
        f"训练环境缺少 Python 包：{', '.join(module for module, _ in missing)}。"
        f'请在终端运行：\"{python or sys.executable}\" -m pip install {names}'
    )


def preflight(job: dict[str, Any]) -> None:
    missing = missing_packages()
    if missing:
        raise TrainerError(preflight_message(missing))
    directory = str(job.get("classifiersDir") or "").strip()
    if directory:
        try:
            os.makedirs(directory, exist_ok=True)
        except OSError as error:
            raise TrainerError(f"分类器目录不可写：{directory}（{error}）") from error


# --------------------------------------------------------------------------- #
# 数据
# --------------------------------------------------------------------------- #


class _Data:
    def __init__(self) -> None:
        self.canvases: list[Any] = []
        self.labels: list[int] = []
        self.splits: list[str] = []
        self.sizes: list[tuple[int, int]] = []
        self.frames = 0
        self.val_frames = 0
        self.val_groups: list[str] = []
        self.groups = 0

    def indices(self, split: str) -> list[int]:
        return [index for index, value in enumerate(self.splits) if value == split]


def read_samples(dataset_dir: Path) -> dict[str, Any]:
    path = dataset_dir / "samples.json"
    if not path.is_file():
        raise TrainerError(f"训练数据集缺少 samples.json：{path}")
    document = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(document, dict) or document.get("version") != 1 or not document.get("boxes"):
        raise TrainerError("samples.json 格式不对或没有框")
    return document


def load_data(dataset_dir: Path, document: dict[str, Any], size: tuple[int, int], augment: Any) -> _Data:
    import cv2
    import numpy as np

    classes = list(document["classes"])
    index_of = {label: index for index, label in enumerate(classes)}
    frames = {frame["id"]: frame for frame in document["frames"]}
    by_frame: dict[str, list[dict[str, Any]]] = {}
    for box in document["boxes"]:
        by_frame.setdefault(box["frame"], []).append(box)
    data = _Data()
    val_groups: set[str] = set()
    all_groups: set[str] = set()
    for frame_id in sorted(by_frame):
        meta = frames[frame_id]
        raw = np.fromfile(str(dataset_dir / meta["file"]), dtype=np.uint8)
        frame = cv2.imdecode(raw, cv2.IMREAD_COLOR)
        if frame is None:
            raise TrainerError(f"训练图片读取失败：{meta['file']}")
        data.frames += 1
        all_groups.add(str(meta.get("group")))
        split_of_frame = by_frame[frame_id][0]["split"]
        if split_of_frame == "val":
            data.val_frames += 1
            val_groups.add(str(meta.get("group")))
        for box in by_frame[frame_id]:
            x, y, w, h = (int(value) for value in box["rect"])
            data.canvases.append(augment.context_patch(frame, (x, y, w, h), size))
            data.labels.append(index_of[box["label"]])
            data.splits.append(box["split"])
            data.sizes.append((w, h))
    data.val_groups = sorted(val_groups)
    data.groups = len(all_groups)
    return data


# --------------------------------------------------------------------------- #
# 训练
# --------------------------------------------------------------------------- #


def resolve_device(requested: str, torch: Any) -> str:
    wanted = (requested or "auto").strip().lower()
    available = bool(torch.cuda.is_available())
    if wanted in ("", "auto"):
        return "cuda" if available else "cpu"
    if wanted.startswith("cuda"):
        if not available:
            raise TrainerError("device=cuda 但当前 torch 没有可用的 CUDA（训练环境装的是 CPU 版）")
        return "cuda"
    return "cpu"


def _evaluate(model: Any, torch: Any, views: Any, labels: Any, criterion: Any, device: str) -> tuple[float, Any]:
    """整组 `float32 [N,C,H,W]` 的 `(平均 loss, 预测下标 ndarray)`。"""
    model.eval()
    total, predictions = 0.0, []
    with torch.no_grad():
        for start in range(0, len(views), EVAL_BATCH):
            x = torch.from_numpy(views[start : start + EVAL_BATCH]).to(device)
            y = torch.from_numpy(labels[start : start + EVAL_BATCH]).to(device)
            logits = model(x)
            total += criterion(logits, y).item() * len(x)
            predictions.append(logits.argmax(1).cpu().numpy())
    import numpy as np

    return total / max(1, len(views)), np.concatenate(predictions) if predictions else np.zeros(0, dtype=np.int64)


def train(job: dict[str, Any], data: _Data, size: tuple[int, int], in_channels: int, modules: dict[str, Any]) -> Any:
    """跑完所有 epoch，返回训练好（最后一个 epoch 权重）的模型与中间量。"""
    torch, np, augment, classifier_model = (modules[key] for key in ("torch", "np", "augment", "model"))
    seed = int(job.get("seed") or 1234)
    torch.manual_seed(seed)
    rng = np.random.default_rng(seed)
    device = resolve_device(str(job.get("device") or "auto"), torch)
    classes = list(job["_classes"])
    epochs, batch = int(job.get("epochs") or 30), int(job.get("batch") or 64)
    pad, color, mode = float(job.get("pad", 0.05)), str(job.get("color") or "rgb"), str(job.get("augment") or "standard")

    train_idx = np.array(data.indices("train"))
    val_idx = np.array(data.indices("val"))
    if len(train_idx) < 2:
        raise TrainerError("训练样本太少（至少需要 2 个训练框）")
    labels = np.array(data.labels, dtype=np.int64)
    counts = np.bincount(labels[train_idx], minlength=len(classes)).astype(np.float64)
    weights = torch.from_numpy(1.0 / np.sqrt(np.maximum(counts[labels[train_idx]], 1.0)))

    model = classifier_model.build_model(len(classes), in_channels).to(device)
    optimizer = torch.optim.AdamW(
        model.parameters(), lr=float(job.get("lr") or 0.002), weight_decay=float(job.get("weightDecay") or 1e-4)
    )
    scheduler = torch.optim.lr_scheduler.CosineAnnealingLR(optimizer, T_max=max(1, epochs))
    criterion = torch.nn.CrossEntropyLoss(label_smoothing=float(job.get("labelSmoothing") or 0.0))
    plain = torch.nn.CrossEntropyLoss()
    generator = torch.Generator().manual_seed(seed)

    val_views = val_labels = None
    if len(val_idx):
        val_views = augment.batch_views(data.canvases, val_idx, size, pad, color=color, mode="none", rng=None)
        val_labels = labels[val_idx]

    proto.progress(0, epochs, {})
    for epoch in range(1, epochs + 1):
        model.train()
        order = train_idx[torch.multinomial(weights, len(train_idx), replacement=True, generator=generator).numpy()]
        loss_sum, correct, seen = 0.0, 0, 0
        for start in range(0, len(order), batch):
            chunk = order[start : start + batch]
            if len(chunk) < 2:  # BatchNorm 训练态不接受 1 个样本
                continue
            x = torch.from_numpy(
                augment.batch_views(data.canvases, chunk, size, pad, color=color, mode=mode, rng=rng)
            ).to(device)
            y = torch.from_numpy(labels[chunk]).to(device)
            optimizer.zero_grad()
            logits = model(x)
            loss = criterion(logits, y)
            loss.backward()
            optimizer.step()
            loss_sum += loss.item() * len(chunk)
            correct += int((logits.argmax(1) == y).sum())
            seen += len(chunk)
        scheduler.step()
        metrics = {"loss": round(loss_sum / max(1, seen), 4), "accuracy": round(correct / max(1, seen), 4)}
        if val_views is not None:
            val_loss, predicted = _evaluate(model, torch, val_views, val_labels, plain, device)
            metrics["valLoss"] = round(val_loss, 4)
            metrics["valAccuracy"] = round(float((predicted == val_labels).mean()), 4)
        proto.progress(epoch, epochs, metrics)
    model.eval()
    return model, device, (val_views, val_labels)


# --------------------------------------------------------------------------- #
# 导出与校验
# --------------------------------------------------------------------------- #


def _bench_ms_per_100(onnx_path: Path, sample: Any) -> float | None:
    import numpy as np

    batch = np.repeat(sample[:1], 100, axis=0)
    try:
        if importlib.util.find_spec("onnxruntime") is not None:
            import onnxruntime as ort

            options = ort.SessionOptions()
            options.intra_op_num_threads = 1
            session = ort.InferenceSession(str(onnx_path), options, providers=["CPUExecutionProvider"])
            run = lambda: session.run(None, {"input": batch})  # noqa: E731
        else:
            import cv2

            net = cv2.dnn.readNetFromONNX(str(onnx_path))

            def run() -> Any:
                net.setInput(batch)
                return net.forward()

        run()
        best = float("inf")
        for _ in range(3):
            started = time.perf_counter()
            run()
            best = min(best, (time.perf_counter() - started) * 1000.0)
        return best
    except Exception:
        return None


def export_and_verify(model: Any, torch: Any, onnx_path: Path, size: tuple[int, int], in_channels: int, sample: Any, classifier_model: Any) -> tuple[int, float | None]:
    """导出 ONNX；有 onnxruntime 时与 PyTorch logits 比对。返回 `(字节数, 每 100 张毫秒)`。"""
    import numpy as np

    proto.log("导出 ONNX")
    model.cpu().eval()
    nbytes = classifier_model.export_onnx(model, onnx_path, size, in_channels)
    import onnx

    onnx.checker.check_model(onnx.load(str(onnx_path)))
    if importlib.util.find_spec("onnxruntime") is None:
        proto.log("未安装 onnxruntime，已跳过导出一致性校验")
    else:
        proto.log("一致性校验")
        import onnxruntime as ort

        batch = sample[:PARITY_SAMPLES]
        session = ort.InferenceSession(str(onnx_path), providers=["CPUExecutionProvider"])
        got = session.run(None, {"input": batch})[0]
        with torch.no_grad():
            want = model(torch.from_numpy(batch)).numpy()
        difference = float(np.abs(got - want).max())
        if difference >= PARITY_TOLERANCE:
            raise TrainerError(f"ONNX 导出一致性校验失败：最大 logits 差 {difference:.2e}（≥{PARITY_TOLERANCE}）")
    return nbytes, _bench_ms_per_100(onnx_path, sample)


# --------------------------------------------------------------------------- #
# 入口
# --------------------------------------------------------------------------- #


def run(job: dict[str, Any]) -> dict[str, Any]:
    """执行一次训练；返回 `done` 事件的内容（`model` / `meta` 路径）。"""
    preflight(job)
    import numpy as np
    import torch

    from . import classifier_augment, classifier_model, classifier_report

    dataset_dir = Path(str(job.get("dataset") or "")).resolve()
    out_dir = Path(str(job.get("out") or (dataset_dir.parent / "output"))).resolve()
    name = str(job.get("name") or "classifier").strip() or "classifier"
    out_dir.mkdir(parents=True, exist_ok=True)

    document = read_samples(dataset_dir)
    classes = list(document["classes"])
    job["_classes"] = classes
    color = str(job.get("color") or "rgb")
    pad = float(job.get("pad", 0.05))
    in_channels = 1 if color == "gray" else 3
    box_sizes = [(int(box["rect"][2]), int(box["rect"][3])) for box in document["boxes"]]
    size = classifier_report.resolve_input_size(job.get("inputSize", "auto"), box_sizes)
    proto.log(f"载入 {len(document['boxes'])} 个框，输入尺寸 {size[0]}×{size[1]}")
    data = load_data(dataset_dir, document, size, classifier_augment)

    modules = {"torch": torch, "np": np, "augment": classifier_augment, "model": classifier_model}
    model, device, (val_views, val_labels) = train(job, data, size, in_channels, modules)

    # 报告：验证集预测 + 干净（无增强）训练集准确率，均用最后一个 epoch 的权重
    plain = torch.nn.CrossEntropyLoss()
    val_predicted: list[int] = []
    if val_views is not None:
        _, predicted = _evaluate(model, torch, val_views, val_labels, plain, device)
        val_predicted = [int(item) for item in predicted]
    train_idx = data.indices("train")
    train_views = classifier_augment.batch_views(data.canvases, train_idx, size, pad, color=color, mode="none", rng=None)
    train_labels = np.array([data.labels[i] for i in train_idx], dtype=np.int64)
    _, train_predicted = _evaluate(model, torch, train_views, train_labels, plain, device)
    train_accuracy = float((train_predicted == train_labels).mean())

    onnx_path = out_dir / f"{name}.onnx"
    sample = train_views if len(train_views) else val_views
    nbytes, infer_ms = export_and_verify(model, torch, onnx_path, size, in_channels, sample, classifier_model)

    split = {key: document["split"].get(key) for key in ("by", "trainGroups", "valGroups", "fallback")}
    params = classifier_model.count_params(model)
    report = classifier_report.build_report(
        classes=classes,
        input_size=size,
        color=color,
        pad=pad,
        params=params,
        onnx_bytes=nbytes,
        opset=classifier_model.OPSET,
        epochs=int(job.get("epochs") or 30),
        train_samples=len(train_idx),
        train_accuracy=train_accuracy,
        val_truth=[int(item) for item in (val_labels if val_labels is not None else [])],
        val_predicted=val_predicted,
        val_frames=data.val_frames,
        val_groups=data.val_groups,
        window_sizes=data.sizes,
        split=split,
        warnings=list(document["split"].get("warnings") or []),
        infer_ms_per_100=infer_ms,
    )
    window = report["windowSize"]
    metrics: dict[str, float] = {"trainAccuracy": round(train_accuracy, 4)}
    if report["val"]["accuracy"] is not None:
        metrics["valAccuracy"] = report["val"]["accuracy"]
    meta = {
        "schemaVersion": 1,
        "kind": "classifier",
        "arch": classifier_model.ARCH,
        "classes": classes,
        "inputSize": [size[0], size[1]],
        "color": color,
        "pad": pad,
        "input": {"name": "input", "layout": "NCHW", "channelOrder": "RGB", "range": "0-1", "normalizedInModel": True},
        "output": {"name": "logits"},
        "opset": classifier_model.OPSET,
        "params": params,
        "windowSize": {key: window[key] for key in ("median", "p10", "p90")},
        "metrics": metrics,
        "trainedOn": {"frames": data.frames, "boxes": len(data.labels), "groups": data.groups},
        "source": "trained",
        "createdAt": time.strftime("%Y-%m-%dT%H:%M:%S"),
    }
    meta_path = out_dir / f"{name}.json"
    meta_path.write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8")
    (out_dir / f"{name}.report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    proto.emit({"type": "report", "report": report})
    return {"model": str(onnx_path), "meta": str(meta_path)}


def main(argv: list[str] | None = None) -> int:
    """命令入口：`--job <job.json>`；成功 0，失败（已写 error 行）1。"""
    parser = argparse.ArgumentParser(description="GamePilot 分类器训练进程")
    parser.add_argument("--train", action="store_true", help=argparse.SUPPRESS)
    parser.add_argument("--job", required=True, help="job.json 路径")
    args = parser.parse_args(sys.argv[1:] if argv is None else argv)
    try:
        with open(args.job, encoding="utf-8") as handle:
            job = json.load(handle)
        if not isinstance(job, dict):
            raise TrainerError("job.json 必须是对象")
        result = run(job)
    except TrainerError as error:
        proto.emit({"type": "error", "message": str(error)})
        return 1
    except Exception as error:
        proto.emit({"type": "error", "message": f"{type(error).__name__}: {error}"})
        return 1
    proto.emit({"type": "done", **result})
    return 0


if __name__ == "__main__":  # pragma: no cover - 由入口脚本调用
    raise SystemExit(main())
