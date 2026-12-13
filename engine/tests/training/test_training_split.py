"""Configurable validation ratio: RPC, job propagation, and disjoint image splits."""

from __future__ import annotations

import io
import json
import threading
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import cv2
import numpy as np
import pytest

from gamepilot.core.training import training_dataset, training_jobs
from gamepilot.rpc import training as training_rpc
from gamepilot.rpc.stdio import RpcServer


def _rpc(server: RpcServer, output: io.StringIO, method: str, params: dict[str, Any]) -> dict[str, Any]:
    output.seek(0)
    output.truncate()
    server.handle_line(json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}))
    return next(json.loads(line) for line in output.getvalue().splitlines() if json.loads(line).get("id") == 1)


@pytest.mark.parametrize("method", ["model.train.start", "model.dataset.export"])
@pytest.mark.parametrize("ratio", [True, False, None, "0.3", [], {}, 0, 1, -0.1, 1.1, float("nan"), float("inf"), -float("inf")])
def test_rpc_rejects_invalid_val_ratio(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, method: str, ratio: Any
) -> None:
    monkeypatch.setattr(training_rpc.workspace, "active_root", lambda: str(tmp_path))
    output = io.StringIO()
    server = RpcServer(io.StringIO(), output)
    response = _rpc(server, output, method, {"dir": str(tmp_path / "out"), "valRatio": ratio})
    assert "valRatio" in response["error"]["message"]


@pytest.mark.parametrize("params, expected", [({}, 0.2), ({"valRatio": 0.3}, 0.3), ({"valRatio": 0.8}, 0.8)])
def test_rpc_ratio_defaults_and_propagation(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, params: dict[str, Any], expected: float
) -> None:
    captured = []
    monkeypatch.setattr(training_rpc.workspace, "active_root", lambda: str(tmp_path))
    monkeypatch.setattr(
        training_rpc, "JOBS", SimpleNamespace(start=lambda root, request, notify: captured.append(request) or {"jobId": "1"})
    )
    monkeypatch.setattr(training_dataset, "export", lambda root, target, **kwargs: captured.append(kwargs) or {})
    output = io.StringIO()
    server = RpcServer(io.StringIO(), output)
    assert "result" in _rpc(server, output, "model.train.start", params)
    assert captured[-1].val_ratio == expected
    assert "result" in _rpc(server, output, "model.dataset.export", {"dir": str(tmp_path / "out"), **params})
    assert captured[-1]["val_ratio"] == expected


@pytest.mark.parametrize("ratio", [0.2, 0.3, 0.8])
def test_job_passes_ratio_to_export(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, ratio: float) -> None:
    captured = []
    cancel = threading.Event()

    def export(root: str, target: str, **kwargs: Any) -> dict[str, Any]:
        captured.append(kwargs)
        cancel.set()  # Stop after dataset creation; no training process is needed.
        return {"images": 10, "classes": [{"label": "target"}]}

    monkeypatch.setattr(training_dataset, "export", export)
    jobs = training_jobs.TrainingJobs()
    job = training_jobs.TrainJob(job_id="ratio", name="ratio")
    jobs._run(job, training_jobs.TrainRequest(val_ratio=ratio), str(tmp_path), lambda event: None, cancel)
    assert captured[0]["val_ratio"] == ratio
    assert job.state == "cancelled"
    assert training_jobs.TrainRequest().val_ratio == 0.2


def _groups(label_sets: list[list[str]]) -> list[tuple[str, list[training_dataset._Example]]]:
    return [
        (str(index), [training_dataset._Example(label, "wf", "wf", str(index), (0, 0, 1, 1)) for label in labels])
        for index, labels in enumerate(label_sets)
    ]


@pytest.mark.parametrize("ratio, count", [(0.2, 2), (0.3, 3), (0.7, 7), (0.8, 8), (0.00001, 1), (0.99999, 9), (0.25, 2)])
def test_split_exact_count_deterministic_and_multilabel(ratio: float, count: int) -> None:
    groups = _groups([["a", "b", "a"] for _ in range(10)])
    split = training_dataset._split_frames(groups, ["a", "b"], val_ratio=ratio)
    assert len(split) == 10
    assert list(split.values()).count("val") == count
    assert list(split.values()).count("train") == 10 - count
    assert split == training_dataset._split_frames(list(reversed(groups)), ["b", "a"], val_ratio=ratio)


@pytest.mark.parametrize("label_sets, ratio", [
    ([["a"], ["a"], ["b"], ["b"]], 0.5),
    ([["a", "b"], ["a", "c"], ["b"], ["c"]], 0.5),
    ([["a", "b"], ["a", "b"]], 0.8),
])
def test_split_preserves_feasible_class_coverage(label_sets: list[list[str]], ratio: float) -> None:
    groups = _groups(label_sets)
    labels = sorted({label for items in label_sets for label in items})
    split = training_dataset._split_frames(groups, labels, val_ratio=ratio)
    for label in labels:
        assert {split[key] for key, examples in groups if any(item.label == label for item in examples)} == {"train", "val"}


@pytest.mark.parametrize("ratio, expected", [(0.2, 2), (0.3, 3), (0.8, 8), (0.00001, 1), (0.99999, 9)])
def test_export_ten_images_with_multiclass_boxes(tmp_path: Path, ratio: float, expected: int) -> None:
    root = tmp_path / "workflow"
    (root / "annotations").mkdir(parents=True)
    entries = []
    for index in range(10):
        name = f"annotations/{index}.png"
        assert cv2.imwrite(str(root / name), np.full((24, 32, 3), index * 20, dtype=np.uint8))
        for label, rect in [("a", [0, 0, 0.5, 0.5]), ("a", [0.5, 0.5, 0.5, 0.5]), ("b", [0, 0, 1, 1])]:
            entries.append({"template": name, "label": label, "rect": rect})
    (root / "annotations.json").write_text(json.dumps({"version": 1, "groups": {"owner": entries}}), encoding="utf-8")
    target = tmp_path / "export"
    result = training_dataset.export(str(root), str(target), val_ratio=ratio)
    assert (result["images"], result["boxes"], result["train"], result["val"]) == (10, 30, 10 - expected, expected)
    names = []
    for split in ("train", "val"):
        images = list((target / "images" / split).glob("*.jpg"))
        names.append({path.name for path in images})
        assert len(images) == (10 - expected if split == "train" else expected)
        for path in (target / "labels" / split).glob("*.txt"):
            assert len(path.read_text(encoding="utf-8").splitlines()) == 3
    assert names[0].isdisjoint(names[1])
    assert all(item["train"] > 0 and item["val"] > 0 for item in result["classes"])


def test_single_image_export_warns_without_leakage(tmp_path: Path) -> None:
    root = tmp_path / "workflow"
    (root / "annotations").mkdir(parents=True)
    assert cv2.imwrite(str(root / "annotations" / "one.png"), np.zeros((24, 32, 3), dtype=np.uint8))
    (root / "annotations.json").write_text(json.dumps({"version": 1, "groups": {"a": [
        {"template": "annotations/one.png", "label": "a", "rect": [0, 0, 1, 1]},
    ]}}), encoding="utf-8")
    target = tmp_path / "out"
    result = training_dataset.export(str(root), str(target))
    assert (result["images"], result["train"], result["val"]) == (1, 1, 0)
    assert not list((target / "images" / "val").iterdir())
    assert any("至少需要 2 张" in warning for warning in result["warnings"])


def test_split_empty_and_single_image() -> None:
    assert training_dataset._split_frames([], [], val_ratio=0.2) == {}
    assert training_dataset._split_frames(_groups([["a", "b"]]), ["a", "b"], val_ratio=0.99) == {"0": "train"}


@pytest.mark.parametrize("ratio", [True, None, "0.3", float("nan"), float("inf"), 0, 1])
def test_export_validates_ratio_before_filesystem(tmp_path: Path, ratio: Any) -> None:
    with pytest.raises(ValueError, match="val_ratio"):
        training_dataset.export(str(tmp_path), str(tmp_path / "out"), val_ratio=ratio)
    assert not (tmp_path / "out").exists()
