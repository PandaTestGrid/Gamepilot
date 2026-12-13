"""Snapshot cleanup must also cover preparation and preview failures."""

from pathlib import Path
from typing import Any

import pytest

from gamepilot.core.training import training_jobs, training_snapshot
from gamepilot.rpc import training
from tests.training.test_training_snapshot import handlers, snapshot


def test_preview_does_not_materialize_or_require_temporary_storage(monkeypatch: pytest.MonkeyPatch) -> None:
    def fail(value: Any, root: str) -> str:
        pytest.fail("preview must not materialize full-resolution PNGs")

    monkeypatch.setattr(training_snapshot, "materialize", fail)
    result = handlers(monkeypatch)["model.dataset.preview"]({"annotationSnapshot": snapshot()})
    assert result["totalImages"] == 2


def test_job_directory_creation_failure_reaches_terminal_state(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(training_jobs.yolo_component, "model_dir", lambda: tmp_path)

    def fail(**kwargs: Any) -> str:
        raise OSError("no temporary space")

    monkeypatch.setattr(training_jobs.tempfile, "mkdtemp", fail)
    jobs = training_jobs.TrainingJobs()
    started = jobs.start(
        "", training_jobs.TrainRequest(annotation_snapshot=training_snapshot.parse(snapshot())), lambda _: None
    )
    assert jobs._thread is not None
    jobs._thread.join(5)
    state = jobs.status(started["jobId"])
    assert state["state"] == "failed"
    assert "no temporary space" in state["error"]


def test_start_option_validation_creates_no_snapshot_directory(monkeypatch: pytest.MonkeyPatch) -> None:
    def fail(*args: Any, **kwargs: Any) -> str:
        pytest.fail("invalid start must not materialize snapshot")

    monkeypatch.setattr(training_snapshot, "materialize", fail)
    with pytest.raises(ValueError, match="至少选择一个类别"):
        handlers(monkeypatch)["model.train.start"]({"annotationSnapshot": snapshot(), "classes": []})
    with pytest.raises(ValueError):
        training._train_request({"epochs": 0}, "", training_snapshot.parse(snapshot()))
