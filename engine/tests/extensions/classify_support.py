"""detectClassify / classify 测试的共用假件：可编程的定位器、假分类器、带假设备的 VisionService。"""

from __future__ import annotations

import threading
from types import SimpleNamespace
from typing import ClassVar

import numpy as np

from gamepilot.core.classifier import classifier_runtime
from gamepilot.core.classifier.classifier_runtime import ClassResult
from gamepilot.core.extensions import newvision
from gamepilot.core.extensions.newvision import VisionService

FRAME_W, FRAME_H = 400, 200


def class_result(label: str, p1: float = 0.95, p2: float = 0.02, classes=("A", "B", "C")) -> ClassResult:
    index = classes.index(label) if label in classes else 0
    other = (index + 1) % len(classes)
    return ClassResult(index, label, p1, other, classes[other], p2, p1 - p2)


class LocatorModel:
    """假 YoloManager：``script(call_index, crop_shape)`` 返回该区域的原始检测（裁片坐标）。"""

    script = staticmethod(lambda call, shape: [])
    instances: ClassVar[list[LocatorModel]] = []

    def __init__(self, *, model):
        self.name = model
        self.stopped = False
        self.calls: list[dict] = []
        type(self).instances.append(self)

    def preview(self, image, examples, **kwargs):
        assert examples == []
        self.calls.append({"shape": image.shape, **kwargs})
        return type(self).script(len(self.calls) - 1, image.shape), 0, 1

    def shutdown(self):
        self.stopped = True


def make_locator_class(script):
    return type("ScriptedLocator", (LocatorModel,), {"script": staticmethod(script), "instances": []})


class FakeClassifier:
    """假分类器：``script(box_xywh) -> ClassResult``；记录每次 classify_boxes 的参数。"""

    classes = ("A", "B", "C")

    def __init__(self, script):
        self.script = script
        self.calls: list[dict] = []

    def classify_boxes(self, frame, boxes, *, pad=None, crop_top=None):
        assert len(boxes) <= classifier_runtime.MAX_BATCH, "批大小不能超过 256"
        self.calls.append({"frame": frame, "boxes": list(boxes), "pad": pad, "crop_top": crop_top})
        return [self.script(tuple(b)) for b in boxes]


def build_service(tmp_path, monkeypatch, script=None, *, classifier=None, frame=None, models=None, real_runtime=False):
    """返回 (service, locator_class, classifier_holder)；模型目录里有 cards.pt（固定）/loc.pt（定位器）/prompt.pt。"""
    for name in ("cards.pt", "loc.pt", "prompt.pt"):
        (tmp_path / name).write_bytes(b"model")
    monkeypatch.setattr(newvision.yolo_component, "model_dir", lambda: tmp_path)
    monkeypatch.setattr(newvision.yolo_component, "list_models", lambda: ["cards.pt", "loc.pt", "prompt.pt"])
    registry = {
        "cards.pt": {"registered": True, "modelType": "fixed", "classes": ["A", "K"]},
        "loc.pt": {"registered": True, "modelType": "fixed", "classes": ["目标"], "role": "locator"},
        "prompt.pt": {"registered": True, "modelType": "prompt", "classes": []},
    }
    monkeypatch.setattr(newvision.yolo_models, "read_meta", lambda directory, name: registry.get(name))
    if not real_runtime:
        monkeypatch.setattr(classifier_runtime, "list_classifiers", lambda: models or [])
    holder = SimpleNamespace(classifier=classifier)
    names: list[str] = []

    def load(name, backend="auto"):
        names.append(name)
        if holder.classifier is None:
            raise classifier_runtime.ClassifierError(f"分类器不存在或登记信息损坏：{name}。请先在模型训练里训练分类器")
        return holder.classifier

    holder.loaded = names
    if not real_runtime:
        monkeypatch.setattr(classifier_runtime, "load", load)
    session = SimpleNamespace(
        lock=threading.RLock(),
        last_frame=frame if frame is not None else np.zeros((FRAME_H, FRAME_W, 3), dtype=np.uint8),
        controller=SimpleNamespace(display_name="Device"),
    )
    sessions = SimpleNamespace(sessions={"dev": session}, get=lambda ident: {"dev": session}[ident])
    locator = make_locator_class(script or (lambda call, shape: []))
    return VisionService(sessions, factory=locator), locator, holder


def request(**kwargs):
    return {
        "deviceId": "dev",
        "locatorModel": "loc.pt",
        "classifierModel": "cls",
        "regions": [{"id": "hand", "x": 0.25, "y": 0.5, "width": 0.5, "height": 0.5}],
        **kwargs,
    }


def raw(label, conf, x1, y1, x2, y2):
    return {"class": label, "conf": conf, "bbox": [x1, y1, x2, y2]}
