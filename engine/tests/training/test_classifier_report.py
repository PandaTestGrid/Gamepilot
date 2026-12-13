"""分类器报告的纯数学（混淆矩阵、每类指标、窗口统计、输入尺寸自动选择）与模型规格常量。"""

from __future__ import annotations

import pytest

from gamepilot.core.training import classifier_model, classifier_report


def test_confusion_matrix_rows_are_truth() -> None:
    matrix = classifier_report.confusion_matrix([0, 0, 1, 2, 2, 2], [0, 1, 1, 2, 0, 2], 3)
    assert matrix == [[1, 1, 0], [0, 1, 0], [1, 0, 2]]
    assert classifier_report.confusion_matrix([], [], 2) == [[0, 0], [0, 0]]
    with pytest.raises(ValueError, match="越界"):
        classifier_report.confusion_matrix([3], [0], 3)
    with pytest.raises(ValueError, match="长度"):
        classifier_report.confusion_matrix([0], [], 3)


def test_per_class_metrics_and_low_support() -> None:
    matrix = [[4, 1, 0], [0, 0, 0], [1, 0, 1]]
    rows = classifier_report.per_class(["a", "b", "c"], matrix)
    a, b, c = rows
    assert a == {
        "label": "a", "support": 5, "correct": 4, "accuracy": 0.8, "precision": 0.8, "recall": 0.8, "lowSupport": False
    }
    assert b["support"] == 0 and b["accuracy"] is None and b["recall"] is None and b["lowSupport"] is True
    assert b["precision"] == 0.0  # 预测了 1 次但没对
    assert c["support"] == 2 and c["accuracy"] == 0.5 and c["lowSupport"] is True and c["precision"] == 1.0


def test_overall_skips_classes_without_support() -> None:
    accuracy, f1 = classifier_report.overall([[4, 1, 0], [0, 0, 0], [1, 0, 1]])
    assert accuracy == round(5 / 7, 4)
    # a: P=4/5 R=4/5 F1=.8；c: P=1 R=.5 F1=2/3；b 不计入
    assert f1 == round((0.8 + 2 / 3) / 2, 4)
    assert classifier_report.overall([[0, 0], [0, 0]]) == (None, None)


def test_window_stats_percentiles_and_aspect() -> None:
    sizes = [(40 + index, 100 + 2 * index) for index in range(11)]  # 宽 40..50，高 100..120
    stats = classifier_report.window_stats(sizes)
    assert stats["median"] == [45, 110]
    assert stats["p10"] == [41, 102]
    assert stats["p90"] == [49, 118]
    assert stats["aspect"] == pytest.approx(0.41, abs=0.01)
    assert classifier_report.window_stats([])["median"] == [0, 0]


def test_resolve_input_size_auto() -> None:
    tall = [(77, 255)] * 5  # 比例 0.30
    wide = [(200, 70)] * 5  # 比例 2.9
    square = [(60, 62)] * 5
    assert classifier_report.resolve_input_size("auto", tall) == (32, 96)
    assert classifier_report.resolve_input_size(None, wide) == (96, 32)
    assert classifier_report.resolve_input_size("auto", square) == (48, 48)  # 并列取像素更少的
    assert classifier_report.resolve_input_size("auto", []) == (48, 48)
    assert classifier_report.resolve_input_size([64, 64], tall) == (64, 64)
    with pytest.raises(ValueError, match="inputSize"):
        classifier_report.resolve_input_size([50, 50], tall)
    with pytest.raises(ValueError, match="inputSize"):
        classifier_report.resolve_input_size("big", tall)


def _report(**overrides: object) -> dict[str, object]:
    arguments: dict[str, object] = {
        "classes": ["a", "b", "c"],
        "input_size": (32, 96),
        "color": "rgb",
        "pad": 0.05,
        "params": 1000,
        "onnx_bytes": 2048,
        "opset": 17,
        "epochs": 5,
        "train_samples": 60,
        "train_accuracy": 0.9871,
        "val_truth": [0, 0, 1, 1],
        "val_predicted": [0, 1, 1, 1],
        "val_frames": 2,
        "val_groups": ["rec:v"],
        "window_sizes": [(40, 120), (44, 124)],
        "split": {"by": "group", "trainGroups": ["rec:t"], "valGroups": ["rec:v"], "fallback": None},
        "warnings": ["w1"],
        "infer_ms_per_100": 4.8123,
    }
    arguments.update(overrides)
    return classifier_report.build_report(**arguments)  # type: ignore[arg-type]


def test_build_report_shape_and_values() -> None:
    report = _report()
    assert report["method"] == "classifier" and report["classes"] == ["a", "b", "c"]
    assert report["inputSize"] == [32, 96] and report["params"] == 1000 and report["opset"] == 17
    assert report["train"] == {"samples": 60, "accuracy": 0.9871}
    assert report["val"] == {"samples": 4, "frames": 2, "groups": ["rec:v"], "accuracy": 0.75, "macroF1": 0.7333}
    assert report["confusion"] == {"labels": ["a", "b", "c"], "matrix": [[1, 1, 0], [0, 2, 0], [0, 0, 0]]}
    assert report["windowSize"]["median"] == [42, 122]
    assert report["inferMsPer100"] == 4.81
    # 类别 c 在验证集没有样本 → 自动补 warning，且保留传入的 warning
    assert report["warnings"] == ["w1", "类别 c 在验证集中没有样本，未计入每类准确率"]
    assert [row["label"] for row in report["perClass"]] == ["a", "b", "c"]
    assert report["perClass"][2]["accuracy"] is None


def test_build_report_without_validation_set() -> None:
    report = _report(val_truth=[], val_predicted=[], val_frames=0, val_groups=[], infer_ms_per_100=None)
    assert report["val"]["accuracy"] is None and report["val"]["macroF1"] is None and report["val"]["samples"] == 0
    assert report["confusion"]["matrix"] == [[0] * 3] * 3
    assert report["inferMsPer100"] is None
    assert report["warnings"] == ["w1"]  # 没有验证集时不逐类报「没有样本」


# --------------------------------------------------------------------------- #
# 模型规格（纯 Python 部分）
# --------------------------------------------------------------------------- #


def test_expected_params_matches_design() -> None:
    assert classifier_model.expected_params(15, 3) == 80639
    assert classifier_model.expected_params(15, 1) == 80639 - 3 * 16 * 9 + 1 * 16 * 9
    assert classifier_model.expected_params(3, 3) == 79475  # 真实 e2e 训练报告里的参数量
    assert classifier_model.OPSET == 17 and classifier_model.INPUT_NAME == "input"
    assert classifier_model.OUTPUT_NAME == "logits"


def test_build_model_validates_before_importing_torch() -> None:
    with pytest.raises(ValueError, match="至少需要 2 个类别"):
        classifier_model.build_model(1)
    with pytest.raises(ValueError, match="in_channels"):
        classifier_model.build_model(3, 2)


def test_model_shape_params_and_onnx_export(tmp_path) -> None:
    torch = pytest.importorskip("torch", reason="引擎 venv 没有 torch；真实训练见 test_classifier_trainer 的集成用例")
    model = classifier_model.build_model(15, 3)
    assert classifier_model.count_params(model) == classifier_model.expected_params(15, 3) == 80639
    model.eval()
    out = model(torch.rand(2, 3, 96, 32))
    assert tuple(out.shape) == (2, 15)
    assert tuple(classifier_model.build_model(4, 1).eval()(torch.rand(3, 1, 32, 96)).shape) == (3, 4)
    if pytest.importorskip("importlib.util").find_spec("onnx") is None:
        pytest.skip("训练环境没有 onnx 包；导出由 test_classifier_trainer 集成用例覆盖")
    size = classifier_model.export_onnx(model, tmp_path / "m.onnx", (32, 96), 3)
    assert size > 1000
