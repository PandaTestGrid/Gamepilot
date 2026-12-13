"""Training subprocess stderr survives job cleanup without entering RPC unbounded."""

from __future__ import annotations

import io
import json
import threading
from pathlib import Path
from typing import Any, BinaryIO

import pytest

from gamepilot import config
from gamepilot.core.training import training_jobs


class DiagnosticProcess:
    def __init__(self, stdout: bytes, returncode: int) -> None:
        self.stdin = io.BytesIO()
        self.stdout = io.BytesIO(stdout)
        self.returncode = returncode

    def wait(self, timeout: float | None = None) -> int:
        return self.returncode

    def poll(self) -> int:
        return self.returncode


@pytest.fixture
def diagnostic_env(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> dict[str, Any]:
    models = tmp_path / "models"
    models.mkdir()
    job_dir = tmp_path / "job"
    job_dir.mkdir()
    config_dir = tmp_path / "config"
    monkeypatch.setattr(config, "config_dir", lambda: str(config_dir))
    monkeypatch.setattr(training_jobs.yolo_component, "model_dir", lambda: models)
    monkeypatch.setattr(training_jobs.yolo_component, "status", lambda: {})
    monkeypatch.setattr(training_jobs.tempfile, "mkdtemp", lambda **_kwargs: str(job_dir))
    monkeypatch.setattr(
        training_jobs.training_dataset,
        "export",
        lambda *_args, **_kwargs: {
            "images": 1,
            "classes": [{"label": "alpha", "images": 1, "train": 1, "val": 0}],
        },
    )
    monkeypatch.setattr(
        training_jobs,
        "build_launch",
        lambda _path: training_jobs.TrainerLaunch(command=["fake-trainer"], env={}),
    )
    return {"root": tmp_path, "job_dir": job_dir, "log": config_dir / "logs" / "training-worker.log"}


def run_job(
    diagnostic_env: dict[str, Any],
    monkeypatch: pytest.MonkeyPatch,
    *,
    stderr_bytes: bytes,
    stdout: bytes = b"",
    returncode: int = 2,
    cancel: bool = False,
    spawn_error: bool = False,
) -> tuple[training_jobs.TrainJob, BinaryIO, list[dict[str, Any]], DiagnosticProcess]:
    captured: list[BinaryIO] = []
    process = DiagnosticProcess(stdout, returncode)
    cancelled = threading.Event()

    def spawn(_command: Any, *, env: Any, stderr: BinaryIO) -> DiagnosticProcess:
        assert not isinstance(stderr, int), "stderr must be file-backed, not PIPE/DEVNULL"
        assert stderr.fileno() >= 0
        captured.append(stderr)
        stderr.write(stderr_bytes)
        if cancel:
            cancelled.set()
        if spawn_error:
            raise OSError("cannot launch trainer")
        return process

    monkeypatch.setattr(training_jobs, "spawn_worker", spawn)
    jobs = training_jobs.TrainingJobs()
    job = training_jobs.TrainJob(job_id="diagnostic-job", name="diagnostic", classes=["alpha"])
    events: list[dict[str, Any]] = []
    jobs._run(job, training_jobs.TrainRequest(name="diagnostic"), str(diagnostic_env["root"]), events.append, cancelled)
    assert not diagnostic_env["job_dir"].exists()
    assert captured[0].closed
    return job, captured[0], events, process


@pytest.mark.parametrize("json_error", [None, "训练数据无效：缺少类别"])
def test_exit_two_reports_bounded_stderr_and_preserves_primary_error(
    diagnostic_env: dict[str, Any], monkeypatch: pytest.MonkeyPatch, json_error: str | None
) -> None:
    stderr = b"early diagnostic\n" + b"x" * (training_jobs.STDERR_TAIL_BYTES * 3)
    stderr += b"\nusage: trainer --job JOB\nerror: unrecognized arguments: --train\xff\n"
    stdout = (json.dumps({"type": "error", "message": json_error}) + "\n").encode() if json_error else b""
    job, _handle, events, process = run_job(diagnostic_env, monkeypatch, stderr_bytes=stderr, stdout=stdout)
    assert job.state == "failed"
    error = job.error or ""
    assert error.startswith(json_error or "训练进程退出码 2")
    assert "error: unrecognized arguments: --train�" in error
    assert "early diagnostic" not in error
    assert len(error) < training_jobs.STDERR_TAIL_BYTES + 1024
    assert events[-1]["error"] == error
    assert diagnostic_env["log"].read_bytes() == stderr
    assert str(diagnostic_env["log"]) in error
    assert process.stdin.closed and process.stdout.closed


def test_empty_stderr_keeps_generic_exit_code(diagnostic_env: dict[str, Any], monkeypatch: pytest.MonkeyPatch) -> None:
    job, _handle, _events, _process = run_job(diagnostic_env, monkeypatch, stderr_bytes=b"")
    assert job.error == "训练进程退出码 2"
    assert not diagnostic_env["log"].exists()


def test_stderr_handle_closes_on_success(diagnostic_env: dict[str, Any], monkeypatch: pytest.MonkeyPatch) -> None:
    best = diagnostic_env["root"] / "best.pt"
    best.write_bytes(b"weights")
    stdout = (json.dumps({"type": "done", "model": str(best)}) + "\n").encode()
    job, _handle, _events, process = run_job(
        diagnostic_env, monkeypatch, stderr_bytes=b"normal progress", stdout=stdout, returncode=0
    )
    assert job.state == "done"
    assert job.error is None
    assert process.stdin.closed and process.stdout.closed
    assert not diagnostic_env["log"].exists()


def test_stderr_handle_closes_on_cancel(diagnostic_env: dict[str, Any], monkeypatch: pytest.MonkeyPatch) -> None:
    job, _handle, _events, process = run_job(diagnostic_env, monkeypatch, stderr_bytes=b"interrupted", cancel=True)
    assert job.state == "cancelled"
    assert job.error is None
    assert process.stdin.closed and process.stdout.closed
    assert not diagnostic_env["log"].exists()


def test_stderr_handle_closes_when_spawn_raises(
    diagnostic_env: dict[str, Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    job, _handle, _events, _process = run_job(
        diagnostic_env, monkeypatch, stderr_bytes=b"launch diagnostic", spawn_error=True
    )
    assert job.state == "failed"
    assert (job.error or "").startswith("cannot launch trainer")
    assert "launch diagnostic" in (job.error or "")


def test_unwritable_log_does_not_hide_stderr(diagnostic_env: dict[str, Any], monkeypatch: pytest.MonkeyPatch) -> None:
    config_file = diagnostic_env["root"] / "not-a-directory"
    config_file.write_bytes(b"file")
    monkeypatch.setattr(config, "config_dir", lambda: str(config_file))
    job, _handle, _events, _process = run_job(
        diagnostic_env, monkeypatch, stderr_bytes=b"ImportError: missing ultralytics"
    )
    assert (job.error or "").startswith("训练进程退出码 2")
    assert "ImportError: missing ultralytics" in (job.error or "")
