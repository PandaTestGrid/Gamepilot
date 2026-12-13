"""YOLO 推理的两种权重分支：YOLOE（提示向量）与标准检测模型（固定 names）。

全部用假模型/假 ultralytics，不加载真实权重。
"""

from __future__ import annotations

import sys
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import numpy as np
import pytest

from gamepilot.core.yolo import yolo_infer


class _Tensor:
    """够 `boxes.xyxy.cpu().numpy()` 用的最小假张量。"""

    def __init__(self, values: Any) -> None:
        self._values = np.asarray(values)

    def cpu(self) -> _Tensor:
        return self

    def numpy(self) -> np.ndarray[Any, Any]:
        return self._values


class _Boxes:
    def __init__(self) -> None:
        self.xyxy = _Tensor([[1.0, 2.0, 11.0, 22.0], [30.0, 40.0, 50.0, 60.0]])
        self.conf = _Tensor([0.9, 0.4])
        self.cls = _Tensor([1, 0])

    def __len__(self) -> int:
        return len(self.conf.numpy())


class _Result:
    def __init__(self) -> None:
        self.boxes = _Boxes()


class _FakeYolo:
    """最小假 YOLO：names + model（有/没有 set_classes 决定走哪条分支）。"""

    def __init__(self, names: dict[int, str], *, yoloe: bool) -> None:
        self.names = names
        self.predictor: Any = None
        calls: list[tuple[Any, ...]] = []
        if yoloe:
            model: Any = SimpleNamespace(names=names, set_classes=lambda *args: calls.append(args))
        else:
            model = SimpleNamespace(names=names)
        self.model = model
        self.device = ""
        self.predict_calls: list[dict[str, Any]] = []
        self.set_classes_calls = calls

    def to(self, device: str) -> _FakeYolo:
        self.device = device
        return self

    def predict(self, _image: Any, **kwargs: Any) -> list[_Result]:
        self.predict_calls.append(kwargs)
        return [_Result()]


@pytest.fixture()
def fake_ultralytics(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> Any:
    model_path = tmp_path / "weights.pt"
    model_path.write_bytes(b"fake")

    def install(fake: _FakeYolo) -> None:
        fake_torch = SimpleNamespace(cuda=SimpleNamespace(is_available=lambda: False))
        monkeypatch.setitem(sys.modules, "torch", fake_torch)
        monkeypatch.setitem(sys.modules, "ultralytics", SimpleNamespace(YOLO=lambda _path: fake))
        monkeypatch.setattr(yolo_infer, "model_file", lambda model=None: model_path)

    return install


def test_standard_model_configure_ignores_examples(fake_ultralytics: Any) -> None:
    fake = _FakeYolo({0: "enemy", 1: "boss"}, yoloe=False)
    fake_ultralytics(fake)
    detector = yolo_infer.Detector()

    assert detector._yoloe is False
    assert detector.model_type == "fixed"
    # 标准模型不加载提示向量：examples 里的文件根本不用存在，也不会调 set_classes
    detector.configure(["ignored"], [{"path": "not-exist.png", "rect": [0, 0, 1, 1]}])
    assert detector.names == ("enemy", "boss")
    assert fake.set_classes_calls == []
    assert fake.predict_calls == []


def test_standard_model_infer_maps_names(fake_ultralytics: Any) -> None:
    fake = _FakeYolo({0: "enemy", 1: "boss"}, yoloe=False)
    fake_ultralytics(fake)
    detector = yolo_infer.Detector()
    detector.configure([], [])

    dets = detector.infer(np.zeros((64, 64, 3), dtype=np.uint8), conf=0.5, iou=0.4, imgsz=640)
    assert [item["class"] for item in dets] == ["boss", "enemy"], "按 conf 倒序，名字来自模型 names"
    assert dets[0]["conf"] == 0.9
    assert dets[0]["bbox"] == [1.0, 2.0, 11.0, 22.0]
    assert all("mask" not in item for item in dets)
    assert fake.predict_calls and fake.predict_calls[0]["imgsz"] == 640


def test_yoloe_model_is_detected_by_set_classes(fake_ultralytics: Any) -> None:
    fake = _FakeYolo({0: "target"}, yoloe=True)
    fake_ultralytics(fake)
    detector = yolo_infer.Detector()

    assert detector._yoloe is True
    assert detector.model_type == "prompt"
    assert detector.names == ("target",)


def test_standard_model_without_names_raises(fake_ultralytics: Any) -> None:
    fake = _FakeYolo({}, yoloe=False)
    fake_ultralytics(fake)
    detector = yolo_infer.Detector()
    with pytest.raises(ValueError, match="没有类别名"):
        detector.configure([], [])


def test_model_dir_prefers_component_models(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    """装了组件时引擎/worker 都应去组件 models/ 找权重，而不是包内 assets/yolo。"""
    from gamepilot.core.yolo import yolo_component

    models = tmp_path / "models"
    models.mkdir()
    monkeypatch.delenv("GAMEPILOT_YOLO_MODEL_DIR", raising=False)
    monkeypatch.setattr(yolo_component, "model_dir", lambda: models)
    assert yolo_infer.model_dir() == models
