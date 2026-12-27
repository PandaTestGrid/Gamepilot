"""工具内训练后端（`core/training_jobs.py` + `model.train.*` RPC）的单测：全 mock 子进程。"""

from __future__ import annotations

import io
import json
import os
import re
import tempfile
import threading
import time
from collections.abc import Mapping, Sequence
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest

from gamepilot.core.training import training_dataset, training_jobs
from gamepilot.core.yolo import yolo_component
from gamepilot.protocol import (
    METHOD_MODEL_TRAIN_CANCEL,
    METHOD_MODEL_TRAIN_START,
    METHOD_MODEL_TRAIN_STATUS,
)
from gamepilot.rpc import training as training_rpc
from gamepilot.rpc.stdio import RpcServer

# --------------------------------------------------------------------------- #
# 训练宿主命令解析（三态）
# --------------------------------------------------------------------------- #


def _touch(path: Path) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("", encoding="utf-8")
    return path


def test_resolve_trainer_command_uses_train_component(tmp_path: Path) -> None:
    exe = _touch(tmp_path / "gamepilot-yolo.exe")
    command = training_jobs.resolve_trainer_command(
        "job.json",
        worker_exe=exe,
        capabilities=["infer", "train"],
        python_env=None,
        entry_path=tmp_path / "entry.py",
    )
    assert command == [str(exe), "--train", "--job", "job.json"]


def test_resolve_trainer_command_uses_dev_python(tmp_path: Path) -> None:
    python = _touch(tmp_path / "python.exe")
    entry = _touch(tmp_path / "yolo_train_entry.py")
    command = training_jobs.resolve_trainer_command(
        "job.json",
        worker_exe=None,
        capabilities=[],
        python_env=str(python),
        entry_path=entry,
    )
    assert command == [str(python), str(entry), "--job", "job.json"]


def test_resolve_trainer_command_unavailable_message(tmp_path: Path) -> None:
    with pytest.raises(RuntimeError) as raised:
        training_jobs.resolve_trainer_command(
            "job.json",
            worker_exe=None,
            capabilities=["infer"],
            python_env=str(tmp_path / "missing-python.exe"),
            entry_path=tmp_path / "missing-entry.py",
        )
    message = str(raised.value)
    assert "GAMEPILOT_YOLO_TRAINER_PYTHON" in message
    assert "支持训练的 AI 组件" in message


def test_default_trainer_python_detects_user_venv(tmp_path: Path) -> None:
    """默认 trainer venv 放在用户数据目录时无需环境变量即可被探测到。"""
    if os.name == "nt":
        python = _touch(tmp_path / "gamepilot" / "trainer-venv" / "Scripts" / "python.exe")
        env = {"APPDATA": str(tmp_path)}
    else:
        python = _touch(tmp_path / "gamepilot" / "trainer-venv" / "bin" / "python")
        env = {"XDG_DATA_HOME": str(tmp_path)}
    assert training_jobs.default_trainer_python(env) == str(python)
    assert training_jobs.default_trainer_python({"APPDATA": str(tmp_path / "nope")}) in (None, str(python))


# --------------------------------------------------------------------------- #
# 模型名
# --------------------------------------------------------------------------- #


def test_model_name_whitelist_and_dedup(tmp_path: Path) -> None:
    with pytest.raises(ValueError, match="只能包含字母"):
        training_jobs.validate_model_name("战斗 v1")
    with pytest.raises(ValueError, match="不能为空"):
        training_jobs.validate_model_name("  ")

    assert training_jobs.choose_model_name("mymodel", tmp_path) == "mymodel"
    _touch(tmp_path / "mymodel.pt")
    assert training_jobs.choose_model_name("mymodel", tmp_path) == "mymodel-2"
    (tmp_path / "mymodel-2.json").write_text("{}", encoding="utf-8")
    assert training_jobs.choose_model_name("mymodel", tmp_path) == "mymodel-3"

    default = training_jobs.choose_model_name("", tmp_path)
    assert re.fullmatch(r"model-\d{8}-\d{4}", default), default
    _touch(tmp_path / f"{default}.pt")
    assert training_jobs.choose_model_name("", tmp_path).startswith(f"{default}-2")


# --------------------------------------------------------------------------- #
# mock 子进程 / 任务状态机
# --------------------------------------------------------------------------- #


class _FakeProcess:
    """假训练子进程：从事件列表吐 NDJSON；`block=True` 时一直等到被 terminate。"""

    def __init__(self, events: list[dict[str, Any]] | None = None, *, block: bool = False) -> None:
        self._lines = [json.dumps(event, ensure_ascii=False).encode("utf-8") + b"\n" for event in events or []]
        self._index = 0
        self._block = block
        self._stop = threading.Event()
        self.returncode = 0
        self.terminated = False
        self.killed = False
        self.stdin: Any = None
        self.stdout: Any = self

    def readline(self) -> bytes:
        if self._index < len(self._lines):
            line = self._lines[self._index]
            self._index += 1
            return line
        if self._block:
            self._stop.wait(5.0)
        return b""

    def poll(self) -> int | None:
        if self._block and not self._stop.is_set():
            return None
        return self.returncode

    def wait(self, timeout: float | None = None) -> int:
        return self.returncode

    def terminate(self) -> None:
        self.terminated = True
        self._stop.set()

    def kill(self) -> None:
        self.killed = True
        self._stop.set()


@pytest.fixture()
def job_env(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> dict[str, Any]:
    """隔离训练任务：临时目录、假 export、假命令、假子进程、假模型目录。"""
    job_dir = tmp_path / "job"
    job_dir.mkdir()
    models_dir = tmp_path / "models"
    models_dir.mkdir()
    launched: list[dict[str, Any]] = []

    def fake_mkdtemp(prefix: str | None = None, suffix: str | None = None, dir: str | None = None) -> str:
        del prefix, suffix, dir
        return str(job_dir)

    monkeypatch.setattr(tempfile, "mkdtemp", fake_mkdtemp)
    monkeypatch.setattr(yolo_component, "model_dir", lambda: models_dir)

    def fake_build_launch(job_path: str, *, env: Mapping[str, str] | None = None) -> training_jobs.TrainerLaunch:
        del env
        launched.append(json.loads(Path(job_path).read_text(encoding="utf-8")))
        return training_jobs.TrainerLaunch(command=["fake-trainer", "--job", job_path], env={})

    monkeypatch.setattr(training_jobs, "build_launch", fake_build_launch)

    exported_filters: list[dict[str, Any]] = []

    def fake_export(
        _root: str,
        target_dir: str,
        *,
        val_ratio: float = 0.2,
        jpeg_quality: int = 92,
        classes: Sequence[str] | None = None,
        sources: Sequence[str] | None = None,
    ) -> dict[str, Any]:
        del val_ratio, jpeg_quality
        exported_filters.append({"classes": list(classes or ()), "sources": list(sources or ())})
        dataset = Path(target_dir)
        dataset.mkdir(parents=True, exist_ok=True)
        (dataset / "data.yaml").write_text("names:\n  0: alpha\n  1: beta\n", encoding="utf-8")
        return {"classes": [{"label": "alpha"}, {"label": "beta"}], "images": 10, "boxes": 10}

    monkeypatch.setattr(training_dataset, "export", fake_export)
    return {
        "job_dir": job_dir,
        "models_dir": models_dir,
        "root": tmp_path,
        "launched": launched,
        "export_filters": exported_filters,
    }


def _start_job(
    job_env: dict[str, Any],
    monkeypatch: pytest.MonkeyPatch,
    process: _FakeProcess,
    events: list[dict[str, Any]],
    **request_kwargs: Any,
) -> tuple[training_jobs.TrainingJobs, dict[str, str]]:
    def fake_spawn(
        command: Sequence[str],
        *,
        env: Mapping[str, str] | None = None,
        stderr: Any = None,
    ) -> Any:
        del command, env, stderr
        return process

    monkeypatch.setattr(training_jobs, "spawn_worker", fake_spawn)
    jobs = training_jobs.TrainingJobs()
    request = training_jobs.TrainRequest(**request_kwargs)
    started = jobs.start(str(job_env["root"]), request, events.append)
    return jobs, started


def _assert_job_directory_cleaned(jobs: training_jobs.TrainingJobs, job_dir: Path) -> None:
    # The terminal status can be read before the worker's finally block completes.
    thread = jobs._thread
    assert thread is not None
    thread.join(timeout=10)
    assert not thread.is_alive(), "训练线程未退出"
    assert not job_dir.exists(), "临时目录必须清理"


def test_training_job_happy_path_and_model_registration(
    job_env: dict[str, Any], monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    best = tmp_path / "best.pt"
    best.write_bytes(b"weights")
    process = _FakeProcess(
        [
            {
                "type": "progress",
                "epoch": 1,
                "epochs": 2,
                "metrics": {
                    "mAP50": 0.5,
                    "recall": 0.4,
                    "loss": 1.2,
                    "box_loss": 0.7,
                    "cls_loss": 0.3,
                    "dfl_loss": 0.2,
                },
            },
            {"type": "progress", "epoch": 2, "epochs": 2, "metrics": {"mAP50": 0.8, "loss": 1.0}},
            {"type": "done", "model": str(best)},
        ]
    )
    events: list[dict[str, Any]] = []
    jobs, started = _start_job(job_env, monkeypatch, process, events, name="mymodel", epochs=2)

    snapshot = jobs.wait(started["jobId"], timeout=10)
    assert snapshot["state"] == "done"
    assert snapshot["model"] == "mymodel.pt"
    assert snapshot["progress"] == 100.0
    assert snapshot["metrics"] == {"mAP50": 0.8, "loss": 1.0}
    # v1.1：status 带曲线历史与数据集摘要；progress 通知保持轻量（不塞 history）
    assert snapshot["history"] == [
        {"epoch": 1, "mAP50": 0.5, "recall": 0.4, "loss": 1.2},
        {"epoch": 2, "mAP50": 0.8, "loss": 1.0},
    ]
    assert snapshot["dataset"] == {"images": 10, "classes": ["alpha", "beta"], "valFallback": False}
    assert all("history" not in event for event in events), "训练中通知不能带完整 history"

    states = [event["state"] for event in events]
    for expected in ("preparing", "dataset", "training", "saving", "done"):
        assert expected in states
    assert states.index("dataset") < states.index("training") < states.index("saving") < states.index("done")
    progress_event = next(event for event in events if event["state"] == "training" and event.get("metrics"))
    assert progress_event["metrics"]["mAP50"] == 0.5
    assert progress_event["metrics"]["loss"] == 1.2

    # job.json：父进程写清训练所需字段（含内部临时目录）
    payload = job_env["launched"][-1]
    for key in (
        "dataset",
        "base",
        "epochs",
        "imgsz",
        "batch",
        "device",
        "name",
        "classes",
        "out",
        "modelsDir",
        "variant",
    ):
        assert key in payload, key
    assert payload["name"] == "mymodel"
    assert payload["classes"] == ["alpha", "beta"]
    assert payload["epochs"] == 2 and payload["imgsz"] == 640 and payload["batch"] == 8
    assert Path(str(payload["dataset"])) == job_env["job_dir"] / "dataset"
    assert Path(str(payload["out"])).is_relative_to(job_env["job_dir"])

    models_dir = job_env["models_dir"]
    assert (models_dir / "mymodel.pt").read_bytes() == b"weights"
    metadata = json.loads((models_dir / "mymodel.json").read_text(encoding="utf-8"))
    assert metadata["classes"] == ["alpha", "beta"]
    assert metadata["base"] == training_jobs.DEFAULT_BASE
    assert metadata["metrics"] == {"mAP50": 0.8, "loss": 1.0}
    assert metadata["epochs"] == 2
    assert metadata["device"] == "auto"
    assert metadata["source"] == "trained"
    assert metadata["modelType"] == "fixed", "训练产物是固定类别模型，供 model.list/前端区分"
    assert metadata["schemaVersion"] == 2, "登记结构版本"
    assert isinstance(metadata["createdAt"], str) and metadata["createdAt"]

    _assert_job_directory_cleaned(jobs, job_env["job_dir"])


def test_training_job_empty_metrics_does_not_break_history(
    job_env: dict[str, Any], monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    best = tmp_path / "best-empty.pt"
    best.write_bytes(b"weights")
    process = _FakeProcess(
        [
            {"type": "progress", "epoch": 1, "epochs": 2, "metrics": {}},
            {"type": "done", "model": str(best)},
        ]
    )
    events: list[dict[str, Any]] = []
    jobs, started = _start_job(job_env, monkeypatch, process, events, name="empty", epochs=2)
    snapshot = jobs.wait(started["jobId"], timeout=10)

    assert snapshot["state"] == "done"
    assert snapshot["history"] == [{"epoch": 1}], "空 metrics 只记 epoch，不炸"
    assert snapshot["dataset"] == {"images": 10, "classes": ["alpha", "beta"], "valFallback": False}


def test_training_job_failure_cleans_temp(job_env: dict[str, Any], monkeypatch: pytest.MonkeyPatch) -> None:
    process = _FakeProcess([{"type": "error", "message": "torch 很生气"}])
    process.returncode = 1
    events: list[dict[str, Any]] = []
    jobs, started = _start_job(job_env, monkeypatch, process, events, name="boom")

    snapshot = jobs.wait(started["jobId"], timeout=10)
    assert snapshot["state"] == "failed"
    assert "torch 很生气" in str(snapshot["error"])
    _assert_job_directory_cleaned(jobs, job_env["job_dir"])
    assert list(job_env["models_dir"].glob("*.pt")) == []
    failed = [event for event in events if event["state"] == "failed"]
    assert failed and failed[-1].get("error")


def test_training_job_no_host_fails_with_guidance(job_env: dict[str, Any], monkeypatch: pytest.MonkeyPatch) -> None:
    def no_host(_job_path: str, *, env: Mapping[str, str] | None = None) -> training_jobs.TrainerLaunch:
        del env
        raise RuntimeError(training_jobs.NO_TRAINER_MESSAGE)

    monkeypatch.setattr(training_jobs, "build_launch", no_host)
    jobs = training_jobs.TrainingJobs()
    started = jobs.start(str(job_env["root"]), training_jobs.TrainRequest(name="nohost"), lambda _event: None)
    snapshot = jobs.wait(started["jobId"], timeout=10)
    assert snapshot["state"] == "failed"
    assert "GAMEPILOT_YOLO_TRAINER_PYTHON" in str(snapshot["error"])


def test_training_job_cancel(job_env: dict[str, Any], monkeypatch: pytest.MonkeyPatch) -> None:
    process = _FakeProcess(block=True)
    events: list[dict[str, Any]] = []
    jobs, started = _start_job(job_env, monkeypatch, process, events, name="cancelme")

    deadline = time.monotonic() + 5.0
    while time.monotonic() < deadline and jobs.status(started["jobId"])["state"] != "training":
        time.sleep(0.01)
    assert jobs.status(started["jobId"])["state"] == "training"

    assert jobs.cancel(started["jobId"]) == {"cancelled": True}
    snapshot = jobs.wait(started["jobId"], timeout=10)
    assert snapshot["state"] == "cancelled"
    assert snapshot.get("error") is None
    assert process.terminated or process.killed
    _assert_job_directory_cleaned(jobs, job_env["job_dir"])
    assert list(job_env["models_dir"].glob("*.pt")) == []
    assert jobs.cancel(started["jobId"]) == {"cancelled": False}


def test_training_job_single_task_lock(job_env: dict[str, Any], monkeypatch: pytest.MonkeyPatch) -> None:
    process = _FakeProcess(block=True)
    events: list[dict[str, Any]] = []
    jobs, started = _start_job(job_env, monkeypatch, process, events, name="first")

    with pytest.raises(RuntimeError, match="已有训练任务在运行"):
        jobs.start(str(job_env["root"]), training_jobs.TrainRequest(name="second"), events.append)

    jobs.cancel(started["jobId"])
    jobs.wait(started["jobId"], timeout=10)


def test_trainer_metrics_include_losses() -> None:
    from gamepilot.core.yolo.yolo_trainer import _metrics_from

    metrics = _metrics_from(
        SimpleNamespace(
            metrics={
                "metrics/mAP50(B)": 0.5,
                "metrics/recall(B)": 0.4,
                "train/box_loss": 0.7,
                "train/cls_loss": 0.3,
                "train/dfl_loss": 0.2,
            }
        )
    )
    assert metrics == {
        "mAP50": 0.5,
        "recall": 0.4,
        "box_loss": 0.7,
        "cls_loss": 0.3,
        "dfl_loss": 0.2,
        "loss": 1.2,
    }
    # 只有 loss、没有 val 指标时也要能画曲线
    only_loss = _metrics_from(SimpleNamespace(metrics={"train/cls_loss": 0.5}))
    assert only_loss == {"cls_loss": 0.5, "loss": 0.5}
    # ultralytics 8.4：trainer.metrics 只有验证指标，训练 loss 在 tloss/label_loss_items 里
    fallback = _metrics_from(
        SimpleNamespace(
            metrics={"metrics/mAP50(B)": 0.6},
            tloss=[0.7, 0.3, 0.2],
            label_loss_items=lambda tloss: {
                "train/box_loss": float(tloss[0]),
                "train/cls_loss": float(tloss[1]),
                "train/dfl_loss": float(tloss[2]),
            },
        )
    )
    assert fallback == {
        "mAP50": 0.6,
        "box_loss": 0.7,
        "cls_loss": 0.3,
        "dfl_loss": 0.2,
        "loss": 1.2,
    }
    # 连 label_loss_items 都没有时退回 tloss 序列
    raw_tloss = _metrics_from(SimpleNamespace(metrics={}, tloss=[0.4, 0.1, 0.05]))
    assert raw_tloss == {"box_loss": 0.4, "cls_loss": 0.1, "dfl_loss": 0.05, "loss": 0.55}


def test_progress_throttle_caps_rate() -> None:
    payloads: list[dict[str, Any]] = []
    throttle = training_rpc.ProgressThrottle(payloads.append)
    event = {"jobId": "j", "state": "training", "epoch": 1, "epochs": 2, "progress": 50.0}
    throttle(dict(event))
    throttle(dict(event))
    assert len(payloads) == 1, "同一状态 0.5s 内只发一次"
    throttle({**event, "state": "done", "progress": 100.0})
    assert len(payloads) == 2, "状态变化必须立即发"


def test_training_job_scope_filters_forwarded(
    job_env: dict[str, Any], monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    best = tmp_path / "best-scope.pt"
    best.write_bytes(b"weights")
    process = _FakeProcess([{"type": "done", "model": str(best)}])
    events: list[dict[str, Any]] = []
    jobs, started = _start_job(
        job_env,
        monkeypatch,
        process,
        events,
        name="scoped",
        classes=("alpha",),
        sources=("wf-a",),
    )
    snapshot = jobs.wait(started["jobId"], timeout=10)

    assert snapshot["state"] == "done"
    assert job_env["export_filters"][-1] == {"classes": ["alpha"], "sources": ["wf-a"]}, "筛选透传到导出"


def test_training_job_incremental_uses_existing_model_as_parent(
    job_env: dict[str, Any], monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    parent = job_env["models_dir"] / "base-model.pt"
    parent.write_bytes(b"parent-weights")
    best = tmp_path / "best-child.pt"
    best.write_bytes(b"child-weights")
    process = _FakeProcess([{"type": "done", "model": str(best)}])
    events: list[dict[str, Any]] = []
    jobs, started = _start_job(job_env, monkeypatch, process, events, name="child", base="base-model.pt")
    snapshot = jobs.wait(started["jobId"], timeout=10)

    assert snapshot["state"] == "done"
    payload = job_env["launched"][-1]
    assert Path(str(payload["base"])) == parent, "增量训练直接用已有模型权重（不复制）"
    metadata = json.loads((job_env["models_dir"] / "child.json").read_text(encoding="utf-8"))
    assert metadata["parentModel"] == "base-model.pt"
    assert metadata["base"] == "base-model.pt"


def test_train_request_scope_and_base_validation(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    models_dir = tmp_path / "models"
    models_dir.mkdir()
    (models_dir / "existing.pt").write_bytes(b"weights")
    monkeypatch.setattr(yolo_component, "model_dir", lambda: models_dir)
    monkeypatch.setattr(
        training_dataset,
        "options",
        lambda _root: {"classes": ["a", "b"], "sources": [{"workflow": "wf1"}]},
    )

    request = training_rpc._train_request(
        {"classes": ["a"], "sources": ["wf1", "gone"], "baseModel": "yolo11s"}, "/root"
    )
    assert request.classes == ("a",)
    assert request.sources == ("wf1",), "不存在的工作流忽略"
    assert request.base == "yolo11s.pt"

    assert training_rpc._train_request({"base": "yolo11n"}, "/root").base == "yolo11n.pt"
    assert training_rpc._train_request({"baseModel": "existing.pt"}, "/root").base == "existing.pt"

    with pytest.raises(ValueError, match="至少选择一个类别"):
        training_rpc._train_request({"classes": []}, "/root")
    with pytest.raises(ValueError, match="类别「zzz」不在当前数据里"):
        training_rpc._train_request({"classes": ["zzz"]}, "/root")
    with pytest.raises(ValueError, match=r"基础模型「model-9999\.pt」不存在"):
        training_rpc._train_request({"baseModel": "model-9999.pt"}, "/root")
    with pytest.raises(ValueError, match="模型名只能包含"):
        training_rpc._train_request({"baseModel": "../evil.pt"}, "/root")


# --------------------------------------------------------------------------- #
# RPC 层
# --------------------------------------------------------------------------- #


class _FakeJobs:
    def __init__(self) -> None:
        self.on_event: Any = None
        self.calls: list[tuple[str, Any]] = []

    def start(self, root: str, request: training_jobs.TrainRequest, on_event: Any) -> dict[str, str]:
        self.calls.append(("start", (root, request)))
        self.on_event = on_event
        return {"jobId": "job-1", "name": request.name or "auto"}

    def status(self, job_id: str) -> dict[str, Any]:
        self.calls.append(("status", job_id))
        return {"jobId": job_id, "state": "training", "epoch": 1, "epochs": 2, "progress": 50.0}

    def current(self) -> dict[str, Any] | None:
        self.calls.append(("current", None))
        return {"jobId": "job-1", "state": "training", "epoch": 1, "epochs": 2, "progress": 50.0}

    def cancel(self, job_id: str) -> dict[str, bool]:
        self.calls.append(("cancel", job_id))
        return {"cancelled": True}


def _rpc_call(server: RpcServer, out: io.StringIO, method: str, params: dict[str, Any]) -> dict[str, Any]:
    out.seek(0)
    out.truncate(0)
    server.handle_line(json.dumps({"jsonrpc": "2.0", "id": 11, "method": method, "params": params}))
    for line in out.getvalue().splitlines():
        message: dict[str, Any] = json.loads(line)
        if message.get("id") == 11:
            return message
    raise AssertionError(f"没有收到 {method} 的响应: {out.getvalue()!r}")


def test_jobs_current_reports_running_job() -> None:
    """`current()`：没训练过返回 None；有任务时返回带曲线的快照，供界面重开恢复。"""
    jobs = training_jobs.TrainingJobs()
    assert jobs.current() is None
    job = training_jobs.TrainJob(
        job_id="j1",
        name="m1",
        epochs=3,
        base="yolo11n.pt",
        device="cpu",
        started_at=time.monotonic(),
    )
    job.state = "training"
    job.epoch = 2
    jobs._job = job
    snapshot = jobs.current()
    assert snapshot is not None
    assert snapshot["jobId"] == "j1"
    assert snapshot["state"] == "training"
    assert snapshot["epoch"] == 2
    assert snapshot["history"] == []
    assert "dataset" in snapshot


def test_rpc_train_handlers_validation_and_notify(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    fake = _FakeJobs()
    monkeypatch.setattr(training_rpc, "JOBS", fake)
    monkeypatch.setenv("GAMEPILOT_WORKSPACE_DIR", str(tmp_path / "workspace"))
    monkeypatch.setenv("GAMEPILOT_CONFIG_DIR", str(tmp_path / "config"))
    out = io.StringIO()
    server = RpcServer(io.StringIO(), out)

    invalid = _rpc_call(server, out, METHOD_MODEL_TRAIN_START, {"epochs": 0})
    assert "error" in invalid and "epochs" in invalid["error"]["message"]
    invalid = _rpc_call(server, out, METHOD_MODEL_TRAIN_START, {"imgsz": 500})
    assert "error" in invalid and "imgsz" in invalid["error"]["message"]
    invalid = _rpc_call(server, out, METHOD_MODEL_TRAIN_START, {"batch": 99})
    assert "error" in invalid and "batch" in invalid["error"]["message"]
    invalid = _rpc_call(server, out, METHOD_MODEL_TRAIN_START, {"device": "gpu"})
    assert "error" in invalid and "device" in invalid["error"]["message"]
    invalid = _rpc_call(server, out, METHOD_MODEL_TRAIN_START, {"name": "有中文"})
    assert "error" in invalid and "模型名" in invalid["error"]["message"]
    invalid = _rpc_call(server, out, METHOD_MODEL_TRAIN_START, {"classes": []})
    assert "error" in invalid and "至少选择一个类别" in invalid["error"]["message"]
    invalid = _rpc_call(server, out, METHOD_MODEL_TRAIN_START, {"baseModel": "model-9999.pt"})
    assert "error" in invalid and "不存在" in invalid["error"]["message"]

    started = _rpc_call(
        server,
        out,
        METHOD_MODEL_TRAIN_START,
        {"name": "m1", "epochs": 2, "imgsz": 480, "batch": 4, "device": "cpu"},
    )
    assert "error" not in started, started
    assert started["result"] == {"jobId": "job-1", "name": "m1"}
    root, request = fake.calls[-1][1]
    assert Path(root) == (tmp_path / "workspace").resolve()
    assert request.epochs == 2 and request.imgsz == 480 and request.batch == 4 and request.device == "cpu"
    assert request.base == "yolo11n.pt" and request.classes == () and request.sources == ()

    status = _rpc_call(server, out, METHOD_MODEL_TRAIN_STATUS, {"jobId": "job-1"})
    assert status["result"]["state"] == "training"
    cancelled = _rpc_call(server, out, METHOD_MODEL_TRAIN_CANCEL, {"jobId": "job-1"})
    assert cancelled["result"] == {"cancelled": True}

    # 不带 jobId：界面重开时靠它恢复正在跑的任务 / 取消它
    assert _rpc_call(server, out, METHOD_MODEL_TRAIN_STATUS, {})["result"]["jobId"] == "job-1"
    assert _rpc_call(server, out, METHOD_MODEL_TRAIN_CANCEL, {})["result"] == {"cancelled": True}
    assert ("current", None) in fake.calls

    # 进度通知：fake 拿到 on_event 后触发一次 → server.notify 写 model.train.progress
    assert fake.on_event is not None
    fake.on_event({"jobId": "job-1", "state": "training", "epoch": 1, "epochs": 2, "progress": 50.0})
    notifications = [json.loads(line) for line in out.getvalue().splitlines() if "model.train.progress" in line]
    assert notifications and notifications[-1]["method"] == "model.train.progress"
    assert notifications[-1]["params"]["jobId"] == "job-1"
