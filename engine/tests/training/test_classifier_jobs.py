"""分类器 / 定位器训练任务：job 规划、NDJSON 事件处理、登记、宿主解析（全 mock 子进程）。"""

from __future__ import annotations

import json
import re
import shutil
from collections.abc import Mapping, Sequence
from pathlib import Path
from typing import Any

import pytest

from gamepilot.core.classifier import classifier_registry
from gamepilot.core.training import (
    training_classifier_dataset,
    training_dataset,
    training_jobs,
    training_methods,
)
from gamepilot.core.yolo import yolo_component, yolo_models
from gamepilot.rpc import training as training_rpc
from tests.training.test_training_jobs import _FakeProcess

FIXTURES = Path(__file__).resolve().parents[1] / "fixtures" / "classifier"


@pytest.fixture()
def env(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> dict[str, Any]:
    models_dir = tmp_path / "models"
    models_dir.mkdir()
    monkeypatch.setattr(yolo_component, "model_dir", lambda: models_dir)
    monkeypatch.setattr(yolo_component, "status", lambda: {})
    launched: list[dict[str, Any]] = []
    commands: list[dict[str, Any]] = []

    def fake_build_launch(
        job_path: str, *, env: Mapping[str, str] | None = None, method: str = "yolo"
    ) -> training_jobs.TrainerLaunch:
        del env
        launched.append(json.loads(Path(job_path).read_text(encoding="utf-8")))
        commands.append({"method": method})
        return training_jobs.TrainerLaunch(command=["fake-trainer", "--job", job_path], env={})

    monkeypatch.setattr(training_jobs, "build_launch", fake_build_launch)
    exports: list[dict[str, Any]] = []

    def fake_classifier_export(
        _root: str, target_dir: str, *, val_ratio: float = 0.2, classes: Sequence[str] | None = None, **kwargs: Any
    ) -> dict[str, Any]:
        exports.append({"val_ratio": val_ratio, "classes": classes, **kwargs})
        Path(target_dir).mkdir(parents=True, exist_ok=True)
        split = {"by": "group", "trainGroups": ["rec:a"], "valGroups": ["rec:b"], "fallback": None}
        return {
            "classes": [{"label": "a"}, {"label": "b"}],
            "images": 9,
            "boxes": 40,
            "groups": 2,
            "split": split,
        }

    monkeypatch.setattr(training_classifier_dataset, "export", fake_classifier_export)
    yolo_exports: list[dict[str, Any]] = []

    def fake_yolo_export(_root: str, target_dir: str, **kwargs: Any) -> dict[str, Any]:
        yolo_exports.append(kwargs)
        Path(target_dir).mkdir(parents=True, exist_ok=True)
        (Path(target_dir) / "data.yaml").write_text("names:\n  0: x\n", encoding="utf-8")
        labels = ["目标"] if kwargs.get("merge_label") else ["a", "b"]
        return {"classes": [{"label": label} for label in labels], "images": 4, "boxes": 8}

    monkeypatch.setattr(training_dataset, "export", fake_yolo_export)
    return {
        "tmp": tmp_path,
        "models": models_dir,
        "launched": launched,
        "commands": commands,
        "exports": exports,
        "yolo_exports": yolo_exports,
    }


def _start(
    monkeypatch: pytest.MonkeyPatch, env: dict[str, Any], process: _FakeProcess, events: list[dict[str, Any]], **kwargs: Any
) -> tuple[training_jobs.TrainingJobs, dict[str, str]]:
    monkeypatch.setattr(training_jobs, "spawn_worker", lambda *_a, **_k: process)
    jobs = training_jobs.TrainingJobs()
    started = jobs.start(str(env["tmp"]), training_jobs.TrainRequest(**kwargs), events.append)
    return jobs, started


def _artifacts(env: dict[str, Any], name: str = "cls-out") -> dict[str, str]:
    """子进程「产出」：用 fixture ONNX + 元数据，另写一份报告。"""
    out = env["tmp"] / "child-out"
    out.mkdir(exist_ok=True)
    shutil.copy(FIXTURES / "tiny-cls.onnx", out / f"{name}.onnx")
    shutil.copy(FIXTURES / "tiny-cls.json", out / f"{name}.json")
    (out / f"{name}.report.json").write_text(json.dumps({"from": "file"}), encoding="utf-8")
    return {"model": str(out / f"{name}.onnx"), "meta": str(out / f"{name}.json")}


REPORT = {"method": "classifier", "val": {"accuracy": 0.9}, "classes": ["a", "b"]}


def test_classifier_job_happy_path(env: dict[str, Any], monkeypatch: pytest.MonkeyPatch) -> None:
    events: list[dict[str, Any]] = []
    process = _FakeProcess(
        [
            {"type": "progress", "epoch": 0, "epochs": 2, "metrics": {}},
            {"type": "log", "message": "载入 40 个框"},
            {"type": "progress", "epoch": 1, "epochs": 2, "metrics": {"loss": 1.2, "accuracy": 0.5, "valLoss": 1.4, "valAccuracy": 0.4}},
            {"type": "progress", "epoch": 2, "epochs": 2, "metrics": {"loss": 0.8, "accuracy": 0.7, "valLoss": 1.0, "valAccuracy": 0.6}},
            {"type": "log", "message": "导出 ONNX"},
            {"type": "report", "report": REPORT},
            {"type": "done", **_artifacts(env)},
        ]
    )
    jobs, started = _start(monkeypatch, env, process, events, method="classifier", name="mycls", epochs=2, batch=64, split_by="group")
    assert started == {"jobId": started["jobId"], "name": "mycls", "method": "classifier"}
    snapshot = jobs.wait(started["jobId"], timeout=10)

    assert snapshot["state"] == "done" and snapshot["method"] == "classifier"
    assert snapshot["model"] == "mycls.onnx" and snapshot["progress"] == 100.0
    assert snapshot["report"] == REPORT
    assert snapshot["history"] == [
        {"epoch": 1, "loss": 1.2, "accuracy": 0.5, "valLoss": 1.4, "valAccuracy": 0.4},
        {"epoch": 2, "loss": 0.8, "accuracy": 0.7, "valLoss": 1.0, "valAccuracy": 0.6},
    ]
    assert snapshot["dataset"] == {
        "images": 9,
        "classes": ["a", "b"],
        "valFallback": False,
        "boxes": 40,
        "groups": 2,
        "split": {"by": "group", "trainGroups": ["rec:a"], "valGroups": ["rec:b"], "fallback": None},
    }
    # 通知：始终带 method；log 行变成 message（状态仍是 training）；report 只出现在 done 那条
    assert all(event["method"] == "classifier" for event in events)
    assert any(event.get("message") == "导出 ONNX" and event["state"] == "training" for event in events)
    assert [event["state"] for event in events if "report" in event] == ["done"]
    states = [event["state"] for event in events]
    assert states.index("dataset") < states.index("training") < states.index("saving") < states.index("done")

    # job.json
    payload = env["launched"][-1]
    assert payload["method"] == "classifier" and payload["name"] == "mycls"
    assert payload["classes"] == ["a", "b"] and payload["epochs"] == 2 and payload["batch"] == 64
    assert payload["inputSize"] == "auto" and payload["color"] == "rgb" and payload["pad"] == 0.05
    assert payload["augment"] == "standard" and payload["seed"] == 1234
    assert (payload["lr"], payload["weightDecay"], payload["labelSmoothing"]) == (0.002, 0.0001, 0.05)
    assert Path(payload["classifiersDir"]) == classifier_registry.classifier_dir()
    assert env["commands"] == [{"method": "classifier"}]
    # 导出参数：默认按来源组切分
    assert env["exports"][0]["split_by"] == "group" and env["exports"][0]["seed"] == 1234
    assert env["yolo_exports"] == []

    # 登记：onnx/json/report 都在 classifiers 目录；YOLO 模型目录没有被写
    directory = classifier_registry.classifier_dir()
    assert sorted(path.name for path in directory.iterdir()) == ["mycls.json", "mycls.onnx", "mycls.report.json"]
    assert classifier_registry.read_report("mycls") == REPORT  # report 事件优先于文件
    assert [item["name"] for item in classifier_registry.list_models()] == ["mycls"]
    assert list(env["models"].iterdir()) == []


def test_classifier_job_options_reach_job_json(env: dict[str, Any], monkeypatch: pytest.MonkeyPatch) -> None:
    options = training_methods.ClassifierOptions(input_size=(64, 64), color="gray", pad=0.1, augment="light", seed=9)
    process = _FakeProcess([{"type": "done", **_artifacts(env, "o")}])
    jobs, started = _start(monkeypatch, env, process, [], method="classifier", classifier=options, split_by="frame")
    assert re.fullmatch(r"cls-\d{8}-\d{4}", started["name"])  # 缺省名
    jobs.wait(started["jobId"], timeout=10)
    payload = env["launched"][-1]
    assert (payload["inputSize"], payload["color"], payload["pad"], payload["augment"], payload["seed"]) == (
        [64, 64], "gray", 0.1, "light", 9
    )
    assert env["exports"][0]["split_by"] == "frame" and env["exports"][0]["seed"] == 9


def test_classifier_job_falls_back_to_report_file(env: dict[str, Any], monkeypatch: pytest.MonkeyPatch) -> None:
    process = _FakeProcess([{"type": "done", **_artifacts(env)}])
    jobs, started = _start(monkeypatch, env, process, [], method="classifier", name="nof")
    snapshot = jobs.wait(started["jobId"], timeout=10)
    assert snapshot["state"] == "done"
    assert classifier_registry.read_report("nof") == {"from": "file"}


def test_classifier_done_with_missing_files_fails(env: dict[str, Any], monkeypatch: pytest.MonkeyPatch) -> None:
    process = _FakeProcess([{"type": "done", "model": str(env["tmp"] / "no.onnx"), "meta": str(env["tmp"] / "no.json")}])
    jobs, started = _start(monkeypatch, env, process, [], method="classifier", name="bad")
    snapshot = jobs.wait(started["jobId"], timeout=10)
    assert snapshot["state"] == "failed" and "不存在" in snapshot["error"]
    assert classifier_registry.list_models() == []

    process = _FakeProcess([{"type": "done"}])
    jobs, started = _start(monkeypatch, env, process, [], method="classifier", name="bad2")
    assert "没有返回" in jobs.wait(started["jobId"], timeout=10)["error"]


def test_classifier_error_event_fails_without_registering(env: dict[str, Any], monkeypatch: pytest.MonkeyPatch) -> None:
    message = '训练环境缺少 Python 包：onnx。请在终端运行："py" -m pip install onnx'
    process = _FakeProcess([{"type": "error", "message": message}])
    process.returncode = 1
    jobs, started = _start(monkeypatch, env, process, [], method="classifier", name="err")
    snapshot = jobs.wait(started["jobId"], timeout=10)
    assert snapshot["state"] == "failed" and "-m pip install onnx" in snapshot["error"]
    assert not classifier_registry.classifier_dir().exists()


def test_classifier_name_conflict_gets_suffix(env: dict[str, Any], monkeypatch: pytest.MonkeyPatch) -> None:
    classifier_registry.register("dup", FIXTURES / "tiny-cls.onnx", FIXTURES / "tiny-cls.json")
    process = _FakeProcess([{"type": "done", **_artifacts(env, "dup2")}])
    jobs, started = _start(monkeypatch, env, process, [], method="classifier", name="dup")
    assert started["name"] == "dup-2"
    assert jobs.wait(started["jobId"], timeout=10)["model"] == "dup-2.onnx"


def test_classifier_timeout_is_planned_from_boxes() -> None:
    plan = training_methods.plan_for("classifier")
    job = training_jobs.TrainJob(job_id="x", name="x", dataset={"boxes": 2051})
    request = training_jobs.TrainRequest(method="classifier", epochs=30)
    assert plan.timeout_seconds(request, job, 12345.0) == pytest.approx(30 * 2051 * 0.01)
    tiny = training_jobs.TrainJob(job_id="y", name="y", dataset={"boxes": 10})
    assert plan.timeout_seconds(request, tiny, 1.0) == 300.0
    assert training_methods.plan_for("yolo").timeout_seconds(request, job, 12345.0) == 12345.0


# --------------------------------------------------------------------------- #
# 训练宿主解析
# --------------------------------------------------------------------------- #


def _touch(path: Path) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("", encoding="utf-8")
    return path


def test_classifier_never_uses_component_trainer(tmp_path: Path) -> None:
    exe = _touch(tmp_path / "yolo.exe")
    python = _touch(tmp_path / "python.exe")
    entry = _touch(tmp_path / "entry.py")
    command = training_jobs.resolve_trainer_command(
        "job.json", worker_exe=exe, capabilities=["train"], python_env=str(python), entry_path=entry, method="classifier"
    )
    assert command == [str(python), str(entry), "--job", "job.json"]
    # 同样的参数 yolo 仍然优先走组件
    assert training_jobs.resolve_trainer_command(
        "job.json", worker_exe=exe, capabilities=["train"], python_env=str(python), entry_path=entry
    )[0] == str(exe)
    with pytest.raises(RuntimeError) as raised:
        training_jobs.resolve_trainer_command(
            "job.json", worker_exe=exe, capabilities=["train"], python_env=None, entry_path=entry, method="classifier"
        )
    assert str(raised.value) == training_jobs.NO_CLASSIFIER_TRAINER_MESSAGE
    assert "torch" in training_jobs.NO_CLASSIFIER_TRAINER_MESSAGE and "onnx" in training_jobs.NO_CLASSIFIER_TRAINER_MESSAGE


def test_build_launch_forwards_method(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    python = _touch(tmp_path / "python.exe")
    entry = _touch(tmp_path / "entry.py")
    exe = _touch(tmp_path / "yolo.exe")
    monkeypatch.setattr(training_jobs, "trainer_entry_path", lambda: entry)
    monkeypatch.setattr(yolo_component, "worker_exe", lambda: exe)
    monkeypatch.setattr(
        yolo_component, "status", lambda: {"manifest": {"capabilities": ["train"], "version": "1.0.0"}}
    )
    env = {training_jobs.TRAINER_PYTHON_ENV: str(python)}
    classifier = training_jobs.build_launch("j.json", env=env, method="classifier")
    assert classifier.command[0] == str(python)
    assert training_jobs.build_launch("j.json", env=env).command[0] == str(exe)


# --------------------------------------------------------------------------- #
# 定位器（mergeClasses）
# --------------------------------------------------------------------------- #


def test_locator_job_merges_classes_and_registers_role(env: dict[str, Any], monkeypatch: pytest.MonkeyPatch) -> None:
    best = env["tmp"] / "best.pt"
    best.write_bytes(b"weights")
    process = _FakeProcess([{"type": "progress", "epoch": 1, "epochs": 1, "metrics": {"mAP50": 0.9}}, {"type": "done", "model": str(best)}])
    jobs, started = _start(monkeypatch, env, process, [], merge_classes=True, epochs=1, imgsz=960)
    assert re.fullmatch(r"loc-\d{8}-\d{4}", started["name"]) and started["method"] == "yolo"
    snapshot = jobs.wait(started["jobId"], timeout=10)
    assert snapshot["state"] == "done" and snapshot["model"] == f"{started['name']}.pt"
    assert "report" not in snapshot
    assert env["yolo_exports"][0]["merge_label"] == "目标"
    assert env["launched"][-1]["classes"] == ["目标"] and env["launched"][-1]["imgsz"] == 960
    meta = json.loads((env["models"] / f"{started['name']}.json").read_text(encoding="utf-8"))
    assert meta["classes"] == ["目标"] and meta["role"] == "locator" and meta["modelType"] == "fixed"
    details = yolo_models.model_details(env["models"])
    assert details[f"{started['name']}.pt"]["role"] == "locator"


def test_plain_yolo_job_has_no_role_and_keeps_legacy_export_call(env: dict[str, Any], monkeypatch: pytest.MonkeyPatch) -> None:
    best = env["tmp"] / "best.pt"
    best.write_bytes(b"w")
    process = _FakeProcess([{"type": "done", "model": str(best)}])
    jobs, started = _start(monkeypatch, env, process, [], name="plain")
    jobs.wait(started["jobId"], timeout=10)
    assert env["yolo_exports"] == [{"classes": None, "sources": None, "val_ratio": 0.2}]
    assert "role" not in json.loads((env["models"] / "plain.json").read_text(encoding="utf-8"))
    assert "role" not in yolo_models.model_details(env["models"])["plain.pt"]


def test_yolo_group_split_is_forwarded(env: dict[str, Any], monkeypatch: pytest.MonkeyPatch) -> None:
    best = env["tmp"] / "best.pt"
    best.write_bytes(b"w")
    process = _FakeProcess([{"type": "done", "model": str(best)}])
    jobs, started = _start(monkeypatch, env, process, [], name="g", split_by="group")
    jobs.wait(started["jobId"], timeout=10)
    assert env["yolo_exports"][0]["split_by"] == "group"


# --------------------------------------------------------------------------- #
# 进度节流
# --------------------------------------------------------------------------- #


def test_throttle_never_drops_messages() -> None:
    sent: list[dict[str, Any]] = []
    throttle = training_rpc.ProgressThrottle(sent.append)
    throttle({"state": "training", "epoch": 1})
    throttle({"state": "training", "epoch": 2})  # 同状态 <0.5s：丢
    throttle({"state": "training", "message": "导出 ONNX"})
    throttle({"state": "training", "message": "一致性校验"})
    assert [item.get("message") or item.get("epoch") for item in sent] == [1, "导出 ONNX", "一致性校验"]
