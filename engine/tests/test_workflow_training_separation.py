"""References and explicit training annotations have disjoint persistence/data paths."""

from __future__ import annotations

import base64
import io
import json
from pathlib import Path
from types import SimpleNamespace

import cv2
import numpy as np
import pytest

from gamepilot.core import workflow_annotations
from gamepilot.core.frame import Frame
from gamepilot.core.recognizer import build_recognizer
from gamepilot.core.training import training_dataset
from gamepilot.core.yolo import yolo_infer
from gamepilot.core.yolo.yolo import YoloManager
from gamepilot.core.yolo.yolo_prompts import reference_config
from gamepilot.rpc.stdio import RpcServer


def image_url() -> str:
    ok, data = cv2.imencode(".png", np.full((24, 32, 3), 100, np.uint8))
    assert ok
    return "data:image/png;base64," + base64.b64encode(data).decode()


def test_annotations_only_save_load_export_and_reference_exclusion(tmp_path: Path) -> None:
    references = {
        "recognizers": {
            "reference": {
                "type": "yolo",
                "classes": ["ignored"],
                "examples": [{"template": "templates/ref.png", "rect": [0, 0, 1, 1], "label": "ignored"}],
            }
        }
    }
    (tmp_path / "graph.json").write_text(json.dumps(references), encoding="utf-8")
    before = (tmp_path / "graph.json").read_bytes()
    assert training_dataset.preview(str(tmp_path))["totalBoxes"] == 0
    saved = workflow_annotations.save(
        str(tmp_path),
        "not-a-recognizer",
        [{"rect": [0.1, 0.2, 0.3, 0.4], "label": "training", "image": image_url(), "source": "manual"}],
    )
    assert saved["count"] == 1 and saved["annotations"][0]["width"] == 32
    assert saved["annotations"][0]["source"] == "manual"
    assert (tmp_path / "graph.json").read_bytes() == before
    assert training_dataset.options(str(tmp_path))["classes"] == ["training"]
    exported = training_dataset.export(str(tmp_path), str(tmp_path / "export"))
    assert exported["boxes"] == 1 and exported["images"] == 1
    workflow_annotations.rename(str(tmp_path), "not-a-recognizer", "renamed")
    assert workflow_annotations.load(str(tmp_path), "not-a-recognizer")["count"] == 0
    assert workflow_annotations.load(str(tmp_path), "renamed")["count"] == 1
    workflow_annotations.save(str(tmp_path), "renamed", [])
    assert training_dataset.preview(str(tmp_path))["totalBoxes"] == 0
    # 保存空标注 = 这一组没有了：不能留一个 0 框的空分组在 annotations.json 里
    assert "renamed" not in workflow_annotations.read_document(str(tmp_path))["groups"]


@pytest.mark.parametrize("rect", [[0, 0, float("nan"), 1], [0, 0, 0, 1], [0, 0, True, 1]])
def test_invalid_annotations_do_not_publish(tmp_path: Path, rect: list) -> None:
    with pytest.raises(ValueError):
        workflow_annotations.save(str(tmp_path), "owner", [{"rect": rect, "image": image_url()}])
    assert not (tmp_path / "annotations.json").exists()


def test_rpc_annotation_only_without_session_or_recognizer(tmp_path: Path) -> None:
    output = io.StringIO()
    server = RpcServer(io.StringIO(), output)
    server.handle_line(
        json.dumps(
            {
                "jsonrpc": "2.0",
                "id": 1,
                "method": "recognizer.annotations.save",
                "params": {
                    "workflowRoot": str(tmp_path),
                    "label": "only-annotations",
                    "annotations": [{"rect": [0, 0, 0.5, 0.5], "label": "train", "image": image_url()}],
                },
            }
        )
    )
    result = next(json.loads(line) for line in output.getvalue().splitlines() if json.loads(line).get("id") == 1)
    assert "error" not in result, result
    assert result["result"]["count"] == 1
    assert not (tmp_path / "graph.json").exists()


def test_duplicate_workflow_keeps_independent_training_data(tmp_path: Path) -> None:
    from gamepilot.library import duplicate_workflow

    source = tmp_path / "source"
    source.mkdir()
    (source / "graph.json").write_text('{"recognizers": {}}', encoding="utf-8")
    workflow_annotations.save(str(source), "train-only", [{"rect": [0, 0, 1, 1], "image": image_url()}])
    target = duplicate_workflow(str(source), str(tmp_path), "copy")
    assert workflow_annotations.load(target, "train-only")["count"] == 1
    assert training_dataset.preview(target)["totalImages"] == 1


def test_annotation_load_surfaces_corruption_and_missing_images(tmp_path: Path) -> None:
    assert workflow_annotations.load(str(tmp_path), "new")["annotations"] == []
    workflow_annotations.save(str(tmp_path), "owner", [{"rect": [0, 0, 1, 1], "image": image_url()}])
    document = workflow_annotations.read_document(str(tmp_path))
    # User-deleted source must be an actionable load failure, not an empty list
    # that the editor might save over the original training annotations.
    path = workflow_annotations.image_path(str(tmp_path), document["groups"]["owner"][0]["template"])
    Path(path).unlink()
    with pytest.raises(OSError):
        workflow_annotations.load(str(tmp_path), "owner")
    (tmp_path / "annotations.json").write_text("{invalid", encoding="utf-8")
    with pytest.raises(ValueError):
        workflow_annotations.load(str(tmp_path), "owner")


def test_text_only_recognizer_runtime_and_union(tmp_path: Path) -> None:
    recognizer = build_recognizer(
        "alias", {"type": "yolo", "textPrompts": [{"label": "按钮", "text": "a red start button"}]}, str(tmp_path)
    )
    captured = []
    recognizer.manager = SimpleNamespace(
        submit=lambda *args, **kw: (
            captured.append(args),
            ([{"class": "按钮", "bbox": [1, 1, 8, 8], "conf": 0.9}], kw["frame_index"]),
        )[1]
    )
    result = recognizer.detect(Frame(np.zeros((24, 32, 3), np.uint8), size=(32, 24), index=1, ts=1.0))
    assert result and result[0].label == "alias"
    assert captured[0][1] == []
    config = captured[0][2]
    assert config == reference_config([{"label": "按钮", "text": "a red start button"}])
    manager = YoloManager()
    manager._remember_config((), config)
    assert manager._union_config() == ((), config)


def test_yoloe_text_embedding_uses_description_but_output_alias() -> None:
    class Tensor:
        def to(self, _device):
            return self

        def mean(self, **_kwargs):
            return self

    calls = []
    names = []
    tensor = Tensor()
    detector = object.__new__(yolo_infer.Detector)
    detector._yoloe = True
    detector.device = "cpu"
    detector._torch = SimpleNamespace(
        cat=lambda *_a, **_kw: tensor,
        nn=SimpleNamespace(functional=SimpleNamespace(normalize=lambda value, **_kw: value)),
    )
    model = SimpleNamespace(
        get_text_pe=lambda text, **_kw: (calls.append(text), tensor)[1],
        set_classes=lambda labels, _v: names.extend(labels),
    )
    detector._model = SimpleNamespace(model=model, predictor=None)
    detector.configure([], reference_config([{"label": "按钮", "text": "a red start button"}]))
    assert calls == [["a red start button"]]
    assert names == ["按钮"]


def test_annotation_keeps_recording_frame_source(tmp_path: Path) -> None:
    saved = workflow_annotations.save(
        str(tmp_path),
        "owner",
        [
            {"rect": [0, 0, 1, 1], "image": image_url(), "recordingId": " rec-1 ", "frameIndex": 12},
            {"rect": [0, 0, 1, 1], "image": image_url()},
        ],
    )
    first, shot = saved["annotations"]
    assert (first["recordingId"], first["frameIndex"]) == ("rec-1", 12)
    assert "recordingId" not in shot and "frameIndex" not in shot
    loaded = workflow_annotations.load(str(tmp_path), "owner")["annotations"][0]
    assert (loaded["recordingId"], loaded["frameIndex"]) == ("rec-1", 12)


@pytest.mark.parametrize(
    "source",
    [
        {"recordingId": "rec-1"},
        {"frameIndex": 3},
        {"recordingId": "", "frameIndex": 3},
        {"recordingId": "rec-1", "frameIndex": -1},
        {"recordingId": "rec-1", "frameIndex": True},
        {"recordingId": "rec-1", "frameIndex": 1.5},
    ],
)
def test_annotation_rejects_partial_or_invalid_frame_source(tmp_path: Path, source: dict) -> None:
    with pytest.raises(ValueError):
        workflow_annotations.save(str(tmp_path), "owner", [{"rect": [0, 0, 1, 1], "image": image_url(), **source}])
