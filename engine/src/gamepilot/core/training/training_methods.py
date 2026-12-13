"""训练方法策略：把 `training_jobs._run` 里「按 method 不同」的部分集中到这里。

- `YoloPlan`：现有 YOLO 训练（`mergeClasses` = 定位器：所有类合并成 `目标`，登记 `role:"locator"`）；
- `ClassifierPlan`：训练 venv 里的小 CNN 分类器 → ONNX → `classifiers/` 登记表。

`training_jobs` 只持有状态机、子进程与 NDJSON 循环；本模块不 import `training_jobs`（避免循环），
只用鸭子类型读 `request` / `job` 的属性。
"""

from __future__ import annotations

import os
import shutil
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Protocol

from ..classifier import classifier_registry
from ..yolo import yolo_component
from . import training_classifier_dataset, training_dataset

#: 定位器训练时所有类别合并成的单类名
LOCATOR_LABEL = "目标"
ROLE_LOCATOR = "locator"
#: 分类器允许的输入尺寸（宽, 高）；None（`inputSize:'auto'`）由训练进程按框宽高比选
INPUT_SIZES: tuple[tuple[int, int], ...] = classifier_registry.INPUT_SIZES
SECONDS_PER_BOX_EPOCH = 0.01
MIN_CLASSIFIER_TIMEOUT_SECONDS = 300.0
CLASSIFIER_LR = 0.002
CLASSIFIER_WEIGHT_DECAY = 0.0001
CLASSIFIER_LABEL_SMOOTHING = 0.05


@dataclass(frozen=True)
class ClassifierOptions:
    """`model.train.start` 的 `classifier` 对象（已校验）。`input_size=None` 表示 auto。"""

    input_size: tuple[int, int] | None = None
    color: str = "rgb"
    pad: float = 0.05
    augment: str = "standard"
    seed: int = 1234


class MethodPlan(Protocol):
    method: str

    def choose_name(self, requested: str) -> str: ...

    def timeout_seconds(self, request: Any, job: Any, default: float) -> float: ...

    def export_dataset(self, root: str, dataset_dir: str, request: Any) -> dict[str, Any]: ...

    def dataset_summary(self, exported: dict[str, Any]) -> dict[str, Any]: ...

    def job_payload(self, request: Any, job: Any, dataset_dir: str, job_dir: str) -> dict[str, Any]: ...

    def finish(self, job: Any, done: dict[str, Any]) -> str:
        """校验 `done` 事件的产物并登记；返回登记后的产物文件名（`job.model`）。"""
        ...


def _export_kwargs(request: Any) -> dict[str, Any]:
    return {
        "classes": request.classes or None,
        "sources": request.sources or None,
        "val_ratio": request.val_ratio,
    }


class YoloPlan:
    method = "yolo"

    def __init__(self, merge_classes: bool = False) -> None:
        self.merge_classes = merge_classes

    def choose_name(self, requested: str) -> str:
        from .training_jobs import choose_model_name

        return choose_model_name(requested, yolo_component.model_dir(), "loc" if self.merge_classes else "model")

    def timeout_seconds(self, request: Any, job: Any, default: float) -> float:
        return default

    def export_dataset(self, root: str, dataset_dir: str, request: Any) -> dict[str, Any]:
        kwargs = _export_kwargs(request)
        # 缺省参数保持与历史调用完全一致（测试与外部替身按旧签名工作）
        if self.merge_classes:
            kwargs["merge_label"] = LOCATOR_LABEL
        if request.split_by != "frame":
            kwargs["split_by"] = request.split_by
        return training_dataset.export(root, dataset_dir, **kwargs)

    def dataset_summary(self, exported: dict[str, Any]) -> dict[str, Any]:
        summary: dict[str, Any] = {}
        if isinstance(exported.get("split"), dict):
            summary["split"] = exported["split"]
        return summary

    def job_payload(self, request: Any, job: Any, dataset_dir: str, job_dir: str) -> dict[str, Any]:
        base = request.base
        job.parent_model = ""
        candidate = yolo_component.model_dir() / base
        if not os.path.isabs(base) and candidate.is_file():
            # 增量训练：直接用 models 目录里的已有模型当初始权重（不复制）
            base = str(candidate)
            job.parent_model = request.base
        return {
            "dataset": dataset_dir,
            "base": base,
            "epochs": request.epochs,
            "imgsz": request.imgsz,
            "batch": request.batch,
            "device": request.device,
            "name": job.name,
            "classes": job.classes,
            "out": os.path.join(job_dir, "output"),
            "modelsDir": str(yolo_component.model_dir()),
            "variant": str((yolo_component.status().get("manifest") or {}).get("variant") or ""),
        }

    def finish(self, job: Any, done: dict[str, Any]) -> str:
        best = Path(str(done.get("model") or ""))
        if not done.get("model"):
            raise RuntimeError("训练结束但没有返回模型路径")
        if not best.is_file():
            raise RuntimeError(f"训练产出的模型不存在: {best}")
        models_dir = yolo_component.model_dir()
        models_dir.mkdir(parents=True, exist_ok=True)
        dest = models_dir / f"{job.name}.pt"
        shutil.copy2(best, dest)
        # 训练产物是固定类别检测模型：登记（唯一事实来源）由训练注册写入。
        extra: dict[str, Any] = {
            "base": job.base,
            "metrics": job.metrics,
            "epochs": job.epochs,
            "device": job.device,
            "createdAt": time.strftime("%Y-%m-%dT%H:%M:%S"),
        }
        if job.parent_model:
            extra["parentModel"] = job.parent_model
        if self.merge_classes:
            extra["role"] = ROLE_LOCATOR
        yolo_component.write_model_meta(
            f"{job.name}.pt", model_type="fixed", classes=list(job.classes), source="trained", extra=extra
        )
        return dest.name


class ClassifierPlan:
    method = "classifier"

    def choose_name(self, requested: str) -> str:
        return classifier_registry.choose_name(requested, "cls")

    def timeout_seconds(self, request: Any, job: Any, default: float) -> float:
        boxes = int(job.dataset.get("boxes") or 0) if isinstance(job.dataset, dict) else 0
        return max(MIN_CLASSIFIER_TIMEOUT_SECONDS, float(max(1, request.epochs)) * float(max(1, boxes)) * SECONDS_PER_BOX_EPOCH)

    def export_dataset(self, root: str, dataset_dir: str, request: Any) -> dict[str, Any]:
        options = request.classifier or ClassifierOptions()
        return training_classifier_dataset.export(
            root,
            dataset_dir,
            val_ratio=request.val_ratio,
            classes=request.classes or None,
            sources=request.sources or None,
            split_by=request.split_by,
            seed=options.seed,
        )

    def dataset_summary(self, exported: dict[str, Any]) -> dict[str, Any]:
        return {
            "boxes": int(exported.get("boxes") or 0),
            "groups": int(exported.get("groups") or 0),
            "split": exported.get("split") or {},
        }

    def job_payload(self, request: Any, job: Any, dataset_dir: str, job_dir: str) -> dict[str, Any]:
        options = request.classifier or ClassifierOptions()
        return {
            "method": "classifier",
            "dataset": dataset_dir,
            "out": os.path.join(job_dir, "output"),
            "name": job.name,
            "classifiersDir": str(classifier_registry.classifier_dir()),
            "classes": job.classes,
            "epochs": request.epochs,
            "batch": request.batch,
            "device": request.device,
            "lr": CLASSIFIER_LR,
            "weightDecay": CLASSIFIER_WEIGHT_DECAY,
            "labelSmoothing": CLASSIFIER_LABEL_SMOOTHING,
            "inputSize": list(options.input_size) if options.input_size else "auto",
            "color": options.color,
            "pad": options.pad,
            "augment": options.augment,
            "seed": options.seed,
        }

    def finish(self, job: Any, done: dict[str, Any]) -> str:
        model, meta = str(done.get("model") or ""), str(done.get("meta") or "")
        if not model or not meta:
            raise RuntimeError("训练结束但没有返回分类器模型/元数据路径")
        for path in (model, meta):
            if not Path(path).is_file():
                raise RuntimeError(f"训练产出的文件不存在: {path}")
        report: Any = job.report
        if report is None:
            fallback = Path(model).with_suffix(".report.json")
            report = fallback if fallback.is_file() else None
        classifier_registry.register(job.name, model, meta, report)
        return f"{job.name}.onnx"


def plan_for(method: str, merge_classes: bool = False) -> MethodPlan:
    if method == "classifier":
        return ClassifierPlan()
    return YoloPlan(merge_classes)
