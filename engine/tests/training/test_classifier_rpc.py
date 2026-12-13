"""`model.train.start` / `model.dataset.preview` 的新参数校验与 `classifier.*` RPC（用最小假 server，不起 RpcServer）。"""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest

from gamepilot.core.classifier import classifier_registry
from gamepilot.core.training import training_methods, training_snapshot
from gamepilot.protocol import (
    METHOD_CLASSIFIER_MODELS,
    METHOD_CLASSIFIER_REMOVE,
    METHOD_CLASSIFIER_REPORT,
)
from gamepilot.rpc import classifiers, training
from tests.training.test_classifier_dataset import _dataset
from tests.training.test_training_snapshot import Server, handlers, snapshot

FIXTURES = Path(__file__).resolve().parents[1] / "fixtures" / "classifier"


def _request(params: dict[str, Any], with_snapshot: bool = True):
    parsed = training_snapshot.parse(snapshot()) if with_snapshot else None
    return training._train_request(params, "", parsed)


# --------------------------------------------------------------------------- #
# 默认值：不传新参数 = 现状
# --------------------------------------------------------------------------- #


def test_defaults_are_unchanged_yolo() -> None:
    request = _request({})
    assert (request.method, request.merge_classes, request.split_by, request.classifier) == ("yolo", False, "frame", None)
    assert (request.epochs, request.batch, request.imgsz, request.image_sources) == (100, 8, 640, None)


def test_locator_request() -> None:
    request = _request({"method": "yolo", "mergeClasses": True, "imgsz": 960, "splitBy": "group"})
    assert request.merge_classes is True and request.imgsz == 960 and request.split_by == "group"


def test_classifier_defaults() -> None:
    request = _request({"method": "classifier"})
    assert (request.method, request.epochs, request.batch, request.split_by) == ("classifier", 30, 64, "group")
    assert request.classifier == training_methods.ClassifierOptions()
    assert request.classifier.input_size is None and request.merge_classes is False


def test_classifier_full_options_and_batch_range() -> None:
    request = _request(
        {
            "method": "classifier",
            "batch": 256,
            "epochs": 5,
            "splitBy": "frame",
            "classifier": {"inputSize": [32, 96], "color": "gray", "pad": 0.3, "augment": "none", "seed": 0},
            "name": "my-cls",
            "imgsz": 12345,  # 分类器忽略 imgsz，不校验
        }
    )
    assert request.classifier == training_methods.ClassifierOptions((32, 96), "gray", 0.3, "none", 0)
    assert (request.batch, request.epochs, request.split_by, request.name) == (256, 5, "frame", "my-cls")


@pytest.mark.parametrize(
    ("params", "message"),
    [
        ({"method": "svm"}, "method 只能是"),
        ({"method": 1}, "method 只能是"),
        ({"mergeClasses": 1}, "mergeClasses 必须是布尔值"),
        ({"mergeClasses": "true"}, "mergeClasses 必须是布尔值"),
        ({"method": "classifier", "mergeClasses": True}, "mergeClasses 只用于 YOLO 定位器"),
        ({"splitBy": "random"}, "splitBy 只能是"),
        ({"splitBy": True}, "splitBy 只能是"),
        ({"classifier": {"color": "rgb"}}, "classifier 参数只用于"),
        ({"method": "classifier", "classifier": "x"}, "classifier 必须是对象"),
        ({"method": "classifier", "classifier": {"foo": 1}}, "不支持这些参数：foo"),
        ({"method": "classifier", "classifier": {"inputSize": [50, 50]}}, "classifier.inputSize"),
        ({"method": "classifier", "classifier": {"inputSize": "big"}}, "classifier.inputSize"),
        ({"method": "classifier", "classifier": {"inputSize": [32.0, 96.0]}}, "classifier.inputSize"),
        ({"method": "classifier", "classifier": {"inputSize": [True, 96]}}, "classifier.inputSize"),
        ({"method": "classifier", "classifier": {"color": "hsv"}}, "classifier.color"),
        ({"method": "classifier", "classifier": {"pad": 0.5}}, "classifier.pad"),
        ({"method": "classifier", "classifier": {"pad": True}}, "classifier.pad"),
        ({"method": "classifier", "classifier": {"pad": float("nan")}}, "classifier.pad"),
        ({"method": "classifier", "classifier": {"augment": "heavy"}}, "classifier.augment"),
        ({"method": "classifier", "classifier": {"seed": True}}, "classifier.seed"),
        ({"method": "classifier", "classifier": {"seed": -1}}, "classifier.seed"),
        ({"method": "classifier", "batch": 7}, "batch 必须在 8..256"),
        ({"method": "classifier", "batch": 257}, "batch 必须在 8..256"),
        ({"method": "classifier", "batch": True}, "batch 必须是整数"),
        ({"method": "classifier", "epochs": 201}, "epochs 必须在 1..200"),
        ({"method": "classifier", "baseModel": "yolo11n"}, "不支持增量训练"),
        ({"method": "classifier", "base": "x.pt"}, "不支持增量训练"),
        ({"method": "classifier", "name": "bad name"}, "分类器名只能包含"),
        ({"method": "classifier", "name": "x.report"}, "不能以 .report 结尾"),
        ({"method": "classifier", "classes": ["new"]}, "至少需要 2 个类别"),
        ({"method": "classifier", "classes": []}, "至少选择一个类别"),
        ({"method": "classifier", "classes": ["new", "missing"]}, "不在当前数据里"),
        ({"batch": 64}, "batch 必须在 1..32"),  # yolo 仍受原范围限制
    ],
)
def test_invalid_parameters_are_chinese_errors(params: dict[str, Any], message: str) -> None:
    with pytest.raises(ValueError, match=message):
        _request(params)


def test_valid_class_subset_for_classifier() -> None:
    request = _request({"method": "classifier", "classes": ["new", "other"]})
    assert request.classes == ("new", "other")


# --------------------------------------------------------------------------- #
# imageSources
# --------------------------------------------------------------------------- #


def test_image_sources_are_parsed_and_length_checked() -> None:
    sources = [{"recordingId": "r1", "frameIndex": 3}, None]
    request = _request({"imageSources": sources})
    assert request.image_sources == ({"recordingId": "r1", "frameIndex": 3}, None)
    assert _request({"imageSources": None}).image_sources is None
    with pytest.raises(ValueError, match="一一对应"):
        _request({"imageSources": [None]})
    with pytest.raises(ValueError, match="recordingId"):
        _request({"imageSources": [{"recordingId": "", "frameIndex": 0}, None]})
    with pytest.raises(ValueError, match="imageSources 每项必须是 null 或"):
        _request({"imageSources": [{"recordingId": "r"}, None]})
    with pytest.raises(ValueError, match="annotationSnapshot 一起"):
        _request({"imageSources": [None, None]}, with_snapshot=False)


def test_preview_accepts_sources_and_method(monkeypatch: pytest.MonkeyPatch) -> None:
    parsed, sources = _dataset({"r1": 3, "r2": 2}, per_frame=2)
    raw = {
        "images": list(parsed.images),
        "annotations": [
            {"imageId": a.image_id, "label": a.label, "rect": list(a.rect), "width": a.width, "height": a.height}
            for a in parsed.annotations
        ],
    }
    preview = handlers(monkeypatch)["model.dataset.preview"]
    result = preview({"annotationSnapshot": raw, "imageSources": sources})
    assert [group["id"] for group in result["groups"]] == ["rec:r1", "rec:r2"]
    classifier = preview({"annotationSnapshot": raw, "imageSources": sources, "method": "classifier"})
    assert "hardBlockers" in classifier and any("个框" in item for item in classifier["blockers"])
    with pytest.raises(ValueError, match="method 只能是"):
        preview({"annotationSnapshot": raw, "method": "x"})
    with pytest.raises(ValueError, match="annotationSnapshot 一起"):
        preview({"imageSources": [None]})
    with pytest.raises(ValueError, match="一一对应"):
        preview({"annotationSnapshot": raw, "imageSources": [None]})


def test_start_passes_request_and_returns_method(monkeypatch: pytest.MonkeyPatch) -> None:
    captured: list[Any] = []

    def fake_start(root: str, request: Any, notify: Any) -> dict[str, str]:
        captured.append((root, request))
        return {"jobId": "j", "name": "n", "method": request.method}

    monkeypatch.setattr(training.JOBS, "start", fake_start)
    start = handlers(monkeypatch)["model.train.start"]
    result = start({"annotationSnapshot": snapshot(), "method": "classifier"})
    assert result == {"jobId": "j", "name": "n", "method": "classifier"}
    root, request = captured[0]
    assert root == "" and request.method == "classifier" and request.annotation_snapshot is not None


# --------------------------------------------------------------------------- #
# classifier.* RPC
# --------------------------------------------------------------------------- #


def _classifier_methods() -> dict[str, Any]:
    server = Server()
    classifiers.register(server)
    return server.methods


def test_classifier_rpc_registers_exactly_the_protocol_constants() -> None:
    assert set(_classifier_methods()) == {METHOD_CLASSIFIER_MODELS, METHOD_CLASSIFIER_REPORT, METHOD_CLASSIFIER_REMOVE}
    assert (METHOD_CLASSIFIER_MODELS, METHOD_CLASSIFIER_REPORT, METHOD_CLASSIFIER_REMOVE) == (
        "classifier.models",
        "classifier.report",
        "classifier.remove",
    )


def test_classifier_models_report_remove_flow() -> None:
    methods = _classifier_methods()
    empty = methods["classifier.models"]({})
    assert empty == {"models": [], "dir": str(classifier_registry.classifier_dir())}

    classifier_registry.register("one", FIXTURES / "tiny-cls.onnx", FIXTURES / "tiny-cls.json", {"val": {"accuracy": 0.5}})
    classifier_registry.register("two", FIXTURES / "tiny-cls.onnx", FIXTURES / "tiny-cls.json")
    models = methods["classifier.models"]({})["models"]
    assert [item["name"] for item in models] == ["one", "two"]
    assert models[0]["inputSize"] == [32, 96] and len(models[0]["classes"]) == 15

    assert methods["classifier.report"]({"name": "one"}) == {"val": {"accuracy": 0.5}}
    with pytest.raises(ValueError, match="分类器没有训练报告"):
        methods["classifier.report"]({"name": "two"})
    with pytest.raises(ValueError, match="分类器不存在"):
        methods["classifier.report"]({"name": "ghost"})

    removed = methods["classifier.remove"]({"name": "one"})
    assert removed["removed"] is True and [item["name"] for item in removed["models"]] == ["two"]
    with pytest.raises(ValueError, match="分类器不存在"):
        methods["classifier.remove"]({"name": "one"})
    with pytest.raises(ValueError, match="分类器名"):
        methods["classifier.remove"]({"name": "../two"})
    with pytest.raises(ValueError):
        methods["classifier.report"]({})


def test_session_registers_classifier_rpc() -> None:
    import ast

    source = (Path(training.__file__).parent / "session.py").read_text(encoding="utf-8")
    assert "classifiers.register(server)" in source
    ast.parse(source)
