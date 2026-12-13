"""Current unpersisted annotations are an exclusive, request-local dataset."""

from __future__ import annotations

import base64
import io
import json
from pathlib import Path
from typing import Any

import cv2
import numpy as np
import pytest

from gamepilot.core import workflow_annotations
from gamepilot.core.training import training_dataset, training_jobs, training_snapshot
from gamepilot.rpc import training
from gamepilot.rpc.stdio import RpcServer


def snapshot() -> dict[str, Any]:
    ok, image = cv2.imencode(".png", np.full((24, 32, 3), 100, np.uint8))
    assert ok
    data = "data:image/png;base64," + base64.b64encode(image).decode()
    return {
        "images": [data, data],
        "annotations": [
            {"imageId": 0, "label": "new", "rect": [0.1, 0.1, 0.2, 0.2], "width": 32, "height": 24},
            {"imageId": 1, "label": "other", "rect": [0.5, 0.5, 0.2, 0.2], "width": 32, "height": 24},
        ],
    }


class Server:
    def __init__(self) -> None:
        self.methods: dict[str, Any] = {}

    def method(self, name: str) -> Any:
        def register(fn: Any) -> Any:
            self.methods[name] = fn
            return fn

        return register

    def notify(self, *args: Any) -> None:
        pass


class NoProject:
    def _require_project(self) -> Any:
        pytest.fail("snapshot must not resolve active project")


def handlers(monkeypatch: pytest.MonkeyPatch) -> dict[str, Any]:
    monkeypatch.setattr(training, "_dataset_root", lambda _: pytest.fail("must not resolve workspace"))
    server = Server()
    training.register(server, NoProject())
    return server.methods


def test_preview_excludes_saved_data_includes_unpersisted_and_cleans(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    raw = snapshot()
    workflow_annotations.save(
        str(tmp_path / "old"),
        "old",
        [
            {"image": raw["images"][0], "label": "saved", "rect": [0, 0, 1, 1]},
        ],
    )
    monkeypatch.setenv("GAMEPILOT_WORKSPACE_DIR", str(tmp_path))
    seen: list[Path] = []
    original = training_snapshot.materialize

    def materialize(value: Any, root: str) -> str:
        seen.append(Path(root))
        return original(value, root)

    monkeypatch.setattr(training_snapshot, "materialize", materialize)
    result = handlers(monkeypatch)["model.dataset.preview"]({"annotationSnapshot": raw})
    assert result["totalImages"] == 2  # distinct pool IDs remain distinct source frames
    assert result["totalBoxes"] == 2
    assert result["annotationSnapshot"] is True
    assert result["root"] == "当前标注"
    assert [item["label"] for item in result["classes"]] == ["new", "other"]
    assert [item["workflow"] for item in result["sources"]] == ["当前标注"]
    assert seen == []  # Preview stays in memory; no PNG writes or per-box file scans.
    assert workflow_annotations.load(str(tmp_path / "old"), "old")["count"] == 1


def test_eight_identical_frames_keep_their_own_boxes(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    raw = snapshot()
    raw["images"] = [raw["images"][0]] * 8
    raw["annotations"] = [
        {**raw["annotations"][0], "imageId": index, "rect": [index / 20, 0.1, 0.2, 0.2]}
        for index in range(8)
    ]
    result = handlers(monkeypatch)["model.dataset.preview"]({"annotationSnapshot": raw})
    assert result["annotationFrameIdentity"] is True
    assert result["totalImages"] == 8
    assert result["totalBoxes"] == 8
    assert len(result["samples"]) == 8
    assert all(sample["boxes"] == 1 for sample in result["samples"])
    root = training_snapshot.materialize(training_snapshot.parse(raw), str(tmp_path / "snapshot"))
    target = tmp_path / "export"
    exported = training_dataset.export(root, str(target))
    assert exported["images"] == 8
    labels = list((target / "labels").rglob("*.txt"))
    assert len(labels) == 8
    assert all(len(path.read_text().splitlines()) == 1 for path in labels)


def test_snapshot_frame_identity_survives_preview_and_export(tmp_path: Path) -> None:
    raw = snapshot()
    # Identical pixels, class and box must not merge different pool IDs.
    raw["annotations"][1] = {**raw["annotations"][0], "imageId": 1}
    # More boxes on one pool ID still belong to that frame, not another image.
    raw["annotations"].append({**raw["annotations"][0], "rect": [0.5, 0.5, 0.2, 0.2]})
    root = training_snapshot.materialize(training_snapshot.parse(raw), str(tmp_path / "snapshot"))

    preview = training_dataset.preview(root)
    assert preview["totalImages"] == 2
    assert preview["totalBoxes"] == 3
    assert preview["classes"] == [{"label": "new", "images": 2, "boxes": 3, "workflowCount": 1, "notes": []}]
    assert sorted(sample["boxes"] for sample in preview["samples"]) == [1, 2]

    target = tmp_path / "export"
    exported = training_dataset.export(root, str(target))
    assert exported["images"] == 2
    assert exported["boxes"] == 3
    assert exported["train"] == exported["val"] == 1
    assert json.loads((target / "meta.json").read_text(encoding="utf-8"))["multiBoxFrames"] == 1
    assert exported["classes"][0]["images"] == 2
    images = list((target / "images").rglob("*.jpg"))
    assert len(images) == 2
    assert images[0].read_bytes() == images[1].read_bytes()
    label_files = list((target / "labels").rglob("*.txt"))
    assert sorted(len(path.read_text().splitlines()) for path in label_files) == [1, 2]


@pytest.mark.parametrize(
    "selection,boxes",
    [
        ({"classes": ["new"], "sources": ["当前标注"]}, 1),
        ({"classes": ["other"]}, 1),
        ({"sources": ["old"]}, 0),
        ({"sources": []}, 0),
        ({"classes": []}, 0),
    ],
)
def test_snapshot_preview_filters(monkeypatch: pytest.MonkeyPatch, selection: dict[str, Any], boxes: int) -> None:
    result = handlers(monkeypatch)["model.dataset.preview"]({"annotationSnapshot": snapshot(), **selection})
    assert result["totalBoxes"] == boxes


@pytest.mark.parametrize("method", ["model.dataset.preview", "model.train.start"])
@pytest.mark.parametrize("bad", [None, {}, {"images": [], "annotations": []}, {"samples": []}])
def test_empty_snapshot_never_falls_back(monkeypatch: pytest.MonkeyPatch, method: str, bad: Any) -> None:
    with pytest.raises(ValueError):
        handlers(monkeypatch)[method]({"annotationSnapshot": bad})


@pytest.mark.parametrize(
    "field,value",
    [
        ("imageId", -1),
        ("imageId", True),
        ("imageId", 2),
        ("label", " "),
        ("rect", [0, 0, 0, 1]),
        ("rect", [-0.1, 0, 0.2, 1]),
        ("rect", [0.9, 0, 0.2, 1]),
        ("rect", [0, 0, float("nan"), 1]),
        ("rect", [False, 0, 1, 1]),
        ("width", 31),
        ("height", True),
        ("height", 0),
        ("image", "sample"),
    ],
)
def test_invalid_snapshot_annotations(field: str, value: Any) -> None:
    raw = snapshot()
    raw["annotations"][0][field] = value
    with pytest.raises(ValueError):
        training_snapshot.parse(raw)


@pytest.mark.parametrize("image", ["", "not a data URL", "data:image/png;base64,invalid", "data:image/png;base64,YQ=="])
def test_invalid_snapshot_image(image: str) -> None:
    raw = snapshot()
    raw["images"][0] = image
    with pytest.raises(ValueError):
        training_snapshot.parse(raw)


def test_train_snapshot_options_no_workspace(monkeypatch: pytest.MonkeyPatch) -> None:
    seen = []
    monkeypatch.setattr(
        training.JOBS, "start", lambda root, request, notify: seen.append((root, request)) or {"jobId": "ok"}
    )
    result = handlers(monkeypatch)["model.train.start"](
        {
            "annotationSnapshot": snapshot(),
            "classes": ["new"],
            "sources": ["当前标注"],
        }
    )
    assert result == {"jobId": "ok"}
    root, request = seen[0]
    assert root == ""
    assert request.classes == ("new",)
    assert request.sources == ("当前标注",)
    assert request.annotation_snapshot is not None
    for selection in ({"classes": ["saved"]}, {"sources": ["old"]}, {"sources": []}, {"classes": []}):
        with pytest.raises(ValueError):
            training._train_request(selection, "", training_snapshot.parse(snapshot()))


def test_job_materializes_snapshot_before_export_and_cleans_on_launch_failure(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(training_jobs.yolo_component, "model_dir", lambda: tmp_path / "models")
    monkeypatch.setattr(training_jobs.yolo_component, "status", lambda: {})
    seen: list[Path] = []
    original = training_dataset.export

    def export(root: str, target: str, **kwargs: Any) -> dict[str, Any]:
        seen.append(Path(root).parent)
        assert root != str(tmp_path)
        result = original(root, target, **kwargs)
        assert result["boxes"] == result["images"] == 1
        assert [item["label"] for item in result["classes"]] == ["new"]
        return result

    def launch(*args: Any, **kwargs: Any) -> Any:
        raise RuntimeError("no trainer")

    monkeypatch.setattr(training_dataset, "export", export)
    monkeypatch.setattr(training_jobs, "build_launch", launch)
    jobs = training_jobs.TrainingJobs()
    request = training_jobs.TrainRequest(
        classes=("new",),
        sources=("当前标注",),
        annotation_snapshot=training_snapshot.parse(snapshot()),
    )
    started = jobs.start(str(tmp_path), request, lambda _: None)
    assert jobs._thread is not None
    jobs._thread.join(5)
    assert jobs.status(started["jobId"])["state"] == "failed"
    assert seen and all(not directory.exists() for directory in seen)


def test_thread_start_failure_does_not_lock_jobs(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    jobs = training_jobs.TrainingJobs()
    monkeypatch.setattr(training_jobs.yolo_component, "model_dir", lambda: tmp_path)

    def fail(*args: Any) -> None:
        raise RuntimeError("thread start failed")

    monkeypatch.setattr(training_jobs.threading.Thread, "start", fail)
    for _ in range(2):
        with pytest.raises(RuntimeError, match="thread start failed"):
            jobs.start(
                "", training_jobs.TrainRequest(annotation_snapshot=training_snapshot.parse(snapshot())), lambda _: None
            )
    assert jobs._job is not None and jobs._job.state == "failed"


def test_rpc_snapshot_error_contract(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(training, "_dataset_root", lambda _: pytest.fail("must not resolve workspace"))
    output = io.StringIO()
    server = RpcServer(io.StringIO(), output)
    server.handle_line(
        json.dumps(
            {
                "jsonrpc": "2.0",
                "id": 1,
                "method": "model.train.start",
                "params": {
                    "annotationSnapshot": {"images": [], "annotations": []},
                },
            }
        )
    )
    response = next(json.loads(line) for line in output.getvalue().splitlines() if json.loads(line).get("id") == 1)
    assert "annotationSnapshot.images" in response["error"]["message"]
