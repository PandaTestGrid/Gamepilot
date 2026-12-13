"""分类器训练进程：预检、数据载入、入口分发、NDJSON 协议；以及（可选）真实训练集成用例。

集成用例需要训练 venv（torch + onnx），默认跳过；设 `GAMEPILOT_TRAINER_E2E=1` 运行。
训练 venv 缺 `onnx` 时，它改为断言「预检给出带安装命令的清晰错误」。
"""

from __future__ import annotations

import importlib.util
import json
import os
import subprocess
import sys
from pathlib import Path
from typing import Any

import numpy as np
import pytest

from gamepilot.core.training import classifier_augment, classifier_trainer, training_jobs
from tests.training.classifier_synthetic import BOX, CLASSES, write_dataset

ENGINE = Path(__file__).resolve().parents[2]
ENTRY = ENGINE / "packaging" / "yolo_train_entry.py"


def _lines(output: str) -> list[dict[str, Any]]:
    return [json.loads(line) for line in output.splitlines() if line.startswith("{")]


# --------------------------------------------------------------------------- #
# 预检
# --------------------------------------------------------------------------- #


def test_missing_packages_reports_each_one() -> None:
    present = {"torch", "numpy"}
    missing = classifier_trainer.missing_packages(lambda name: object() if name in present else None)
    assert missing == [("cv2", "opencv-python"), ("onnx", "onnx")]
    assert classifier_trainer.missing_packages(lambda _name: object()) == []

    def broken(_name: str) -> Any:
        raise ValueError("bad spec")

    assert len(classifier_trainer.missing_packages(broken)) == 4


def test_preflight_message_has_copyable_command() -> None:
    message = classifier_trainer.preflight_message([("onnx", "onnx")], python=r"C:\py\python.exe")
    assert message == '训练环境缺少 Python 包：onnx。请在终端运行："C:\\py\\python.exe" -m pip install onnx'
    both = classifier_trainer.preflight_message([("cv2", "opencv-python"), ("onnx", "onnx")], python="py")
    assert "cv2, onnx" in both and '"py" -m pip install opencv-python onnx' in both
    assert sys.executable in classifier_trainer.preflight_message([("onnx", "onnx")])


def test_preflight_raises_trainer_error_when_onnx_missing(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(
        classifier_trainer, "missing_packages", lambda: [("onnx", "onnx")]
    )
    with pytest.raises(classifier_trainer.TrainerError, match="-m pip install onnx"):
        classifier_trainer.preflight({})


def test_preflight_checks_classifiers_dir_is_creatable(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(classifier_trainer, "missing_packages", lambda: [])
    blocker = tmp_path / "file"
    blocker.write_text("x", encoding="utf-8")
    with pytest.raises(classifier_trainer.TrainerError, match="不可写"):
        classifier_trainer.preflight({"classifiersDir": str(blocker / "sub")})
    classifier_trainer.preflight({"classifiersDir": str(tmp_path / "ok")})
    assert (tmp_path / "ok").is_dir()


def test_main_reports_preflight_error_as_ndjson(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsysbinary: Any) -> None:
    monkeypatch.setattr(classifier_trainer, "missing_packages", lambda: [("onnx", "onnx")])
    job = tmp_path / "job.json"
    job.write_text(json.dumps({"method": "classifier"}), encoding="utf-8")
    assert classifier_trainer.main(["--job", str(job)]) == 1
    (event,) = _lines(capsysbinary.readouterr().out.decode("utf-8"))
    assert event["type"] == "error" and "-m pip install onnx" in event["message"]


def test_main_reports_bad_job_file(tmp_path: Path, capsysbinary: Any) -> None:
    assert classifier_trainer.main(["--job", str(tmp_path / "missing.json")]) == 1
    assert _lines(capsysbinary.readouterr().out.decode("utf-8"))[0]["type"] == "error"
    bad = tmp_path / "list.json"
    bad.write_text("[]", encoding="utf-8")
    assert classifier_trainer.main(["--train", "--job", str(bad)]) == 1
    assert "job.json 必须是对象" in _lines(capsysbinary.readouterr().out.decode("utf-8"))[0]["message"]


# --------------------------------------------------------------------------- #
# 数据载入
# --------------------------------------------------------------------------- #


def test_load_data_builds_canvases_labels_and_splits(tmp_path: Path) -> None:
    document = write_dataset(tmp_path, train_frames=3, val_frames=2)
    size = (32, 96)
    data = classifier_trainer.load_data(tmp_path, document, size, classifier_augment)
    assert len(data.canvases) == 15 and data.frames == 5 and data.groups == 2
    assert data.canvases[0].shape == (2 * size[1], 2 * size[0], 3)
    assert len(data.indices("train")) == 9 and len(data.indices("val")) == 6
    assert data.val_frames == 2 and data.val_groups == ["rec:val-rec"]
    assert set(data.labels) == {0, 1, 2} and data.sizes[0] == BOX
    # 类 a = 红色方块：画布中心（框中心）应当是红的（BGR）
    red = next(i for i, label in enumerate(data.labels) if label == 0)
    centre = data.canvases[red][size[1], size[0]]
    assert centre[2] > 150 and centre[0] < 100


def test_load_data_missing_frame_is_clear_error(tmp_path: Path) -> None:
    document = write_dataset(tmp_path, train_frames=1, val_frames=1)
    (tmp_path / "frames" / "f0001.jpg").unlink()
    with pytest.raises(Exception):  # noqa: B017 - fromfile 抛 FileNotFoundError
        classifier_trainer.load_data(tmp_path, document, (32, 96), classifier_augment)


def test_read_samples_validates(tmp_path: Path) -> None:
    with pytest.raises(classifier_trainer.TrainerError, match=r"缺少 samples\.json"):
        classifier_trainer.read_samples(tmp_path)
    (tmp_path / "samples.json").write_text(json.dumps({"version": 2, "boxes": [1]}), encoding="utf-8")
    with pytest.raises(classifier_trainer.TrainerError, match="格式不对"):
        classifier_trainer.read_samples(tmp_path)


def test_resolve_device_requires_cuda_when_asked() -> None:
    class Cuda:
        def __init__(self, available: bool) -> None:
            self.cuda = self
            self._available = available

        def is_available(self) -> bool:
            return self._available

    assert classifier_trainer.resolve_device("auto", Cuda(False)) == "cpu"
    assert classifier_trainer.resolve_device("auto", Cuda(True)) == "cuda"
    assert classifier_trainer.resolve_device("cpu", Cuda(True)) == "cpu"
    with pytest.raises(classifier_trainer.TrainerError, match="没有可用的 CUDA"):
        classifier_trainer.resolve_device("cuda", Cuda(False))


# --------------------------------------------------------------------------- #
# 入口分发
# --------------------------------------------------------------------------- #


def _load_entry(monkeypatch: pytest.MonkeyPatch) -> Any:
    monkeypatch.setenv("GAMEPILOT_YOLO_TRAINER_ENGINE_SRC", str(ENGINE / "src"))
    spec = importlib.util.spec_from_file_location("yolo_train_entry_under_test", ENTRY)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_entry_dispatches_by_job_method(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    from gamepilot.core.yolo import yolo_trainer

    calls: list[tuple[str, list[str]]] = []
    monkeypatch.setattr(classifier_trainer, "main", lambda args: calls.append(("classifier", args)) or 0)
    monkeypatch.setattr(yolo_trainer, "main", lambda args: calls.append(("yolo", args)) or 0)
    entry = _load_entry(monkeypatch)
    for name, payload, expected in (
        ("c.json", {"method": "classifier"}, "classifier"),
        ("y.json", {"method": "yolo"}, "yolo"),
        ("n.json", {"dataset": "x"}, "yolo"),
        ("odd.json", {"method": 3}, "yolo"),
    ):
        path = tmp_path / name
        path.write_text(json.dumps(payload), encoding="utf-8")
        assert entry.main(["--job", str(path)]) == 0
        assert calls[-1] == (expected, ["--job", str(path)])
    # 读不到 job.json / 参数缺失：交给 yolo trainer 报错（保持原行为）
    assert entry.job_method(["--job", str(tmp_path / "gone.json")]) == "yolo"
    assert entry.job_method([]) == "yolo"
    assert entry.job_method(["--job"]) == "yolo"
    (tmp_path / "bad.json").write_text("{nope", encoding="utf-8")
    assert entry.job_method(["--job", str(tmp_path / "bad.json")]) == "yolo"


def test_entry_path_is_the_one_training_jobs_launches() -> None:
    assert training_jobs.trainer_entry_path() == ENTRY


# --------------------------------------------------------------------------- #
# 训练循环（需要 torch；引擎 venv 没有，则跳过）
# --------------------------------------------------------------------------- #


def test_in_process_training_loop_converges(tmp_path: Path, capsysbinary: Any) -> None:
    pytest.importorskip("torch", reason="引擎 venv 没有 torch；真实训练见下方 GAMEPILOT_TRAINER_E2E 集成用例")
    import torch

    from gamepilot.core.training import classifier_model

    document = write_dataset(tmp_path, train_frames=12, val_frames=4)
    data = classifier_trainer.load_data(tmp_path, document, (32, 96), classifier_augment)
    job = {"epochs": 6, "batch": 16, "device": "cpu", "pad": 0.05, "color": "rgb", "augment": "standard", "seed": 1,
           "_classes": CLASSES, "lr": 0.003}
    modules = {"torch": torch, "np": np, "augment": classifier_augment, "model": classifier_model}
    model, *_ = classifier_trainer.train(job, data, (32, 96), 3, modules)
    events = [e for e in _lines(capsysbinary.readouterr().out.decode("utf-8")) if e["type"] == "progress"]
    assert [e["epoch"] for e in events] == [0, 1, 2, 3, 4, 5, 6]
    assert events[-1]["metrics"]["loss"] < events[1]["metrics"]["loss"]
    assert events[-1]["metrics"]["valAccuracy"] > 1 / 3 + 0.2
    assert not model.training


# --------------------------------------------------------------------------- #
# 真实训练集成（训练 venv）
# --------------------------------------------------------------------------- #


def _trainer_python() -> str | None:
    return training_jobs.default_trainer_python()


@pytest.mark.skipif(not os.environ.get("GAMEPILOT_TRAINER_E2E"), reason="设 GAMEPILOT_TRAINER_E2E=1 才跑真实训练")
def test_real_training_in_trainer_venv(tmp_path: Path) -> None:
    python = _trainer_python()
    if python is None:
        pytest.skip("没有训练 venv（%APPDATA%/gamepilot/trainer-venv）")
    write_dataset(tmp_path / "dataset", train_frames=20, val_frames=6)
    job = {
        "method": "classifier", "dataset": str(tmp_path / "dataset"), "out": str(tmp_path / "out"), "name": "e2e",
        "classes": CLASSES, "epochs": 8, "batch": 32, "device": "cpu", "lr": 0.002, "weightDecay": 0.0001,
        "labelSmoothing": 0.05, "inputSize": "auto", "color": "rgb", "pad": 0.05, "augment": "standard", "seed": 1234,
    }
    (tmp_path / "job.json").write_text(json.dumps(job), encoding="utf-8")
    env = {**os.environ, "GAMEPILOT_YOLO_TRAINER_ENGINE_SRC": str(ENGINE / "src"), "PYTHONUTF8": "1"}
    result = subprocess.run(
        [python, str(ENTRY), "--job", str(tmp_path / "job.json")],
        capture_output=True, env=env, timeout=600, check=False,
    )
    events = _lines(result.stdout.decode("utf-8"))
    last = events[-1]
    if last["type"] == "error":
        # 训练 venv 缺 onnx：必须是带安装命令的清晰错误
        assert "onnx" in last["message"] and "-m pip install onnx" in last["message"] and result.returncode == 1
        pytest.skip("训练 venv 没有 onnx 包：只验证了预检错误文案")
    assert result.returncode == 0 and last["type"] == "done"
    progress = [e for e in events if e["type"] == "progress"]
    assert progress[-1]["metrics"]["loss"] < progress[1]["metrics"]["loss"]
    (report,) = [e["report"] for e in events if e["type"] == "report"]
    assert report["val"]["accuracy"] > 1 / 3 + 0.2
    assert report["inputSize"] == [32, 96] and report["classes"] == CLASSES
    assert Path(last["model"]).is_file() and Path(last["meta"]).is_file()
    ort = pytest.importorskip("onnxruntime")
    session = ort.InferenceSession(last["model"], providers=["CPUExecutionProvider"])
    assert session.get_outputs()[0].shape[1] == 3
