"""Dataset previews apply the same annotation selection as training exports."""

from __future__ import annotations

import io
import json
from pathlib import Path
from typing import Any

import cv2
import numpy as np
import pytest

from gamepilot.core.training import training_dataset
from gamepilot.protocol import METHOD_MODEL_DATASET_PREVIEW
from gamepilot.rpc.stdio import RpcServer


@pytest.fixture
def workspace(tmp_path: Path) -> Path:
    root = tmp_path / "workspace"
    for source in ("first", "nested/second"):
        flow = root / source
        (flow / "annotations").mkdir(parents=True)
        # Identical content across workflows must remain a single image.
        assert cv2.imwrite(str(flow / "annotations/shared.png"), np.full((24, 32, 3), 100, np.uint8))
        assert cv2.imwrite(str(flow / "annotations/other.png"), np.full((24, 32, 3), 200, np.uint8))
        annotations = [
            {"template": "annotations/shared.png", "label": "alpha", "rect": [0.1, 0.1, 0.2, 0.2]},
            {"template": "annotations/shared.png", "label": "alpha", "rect": [0.5, 0.1, 0.2, 0.2]},
            {"template": "annotations/shared.png", "label": "beta", "rect": [0.1, 0.5, 0.2, 0.2]},
            {"template": "annotations/other.png", "label": "beta", "rect": [0.5, 0.5, 0.2, 0.2]},
        ]
        # A source-exclusive class catches accidentally unioning the two filters.
        if source == "nested/second":
            annotations.append(
                {"template": "annotations/other.png", "label": "gamma", "rect": [0.1, 0.1, 0.3, 0.3]}
            )
        (flow / "annotations.json").write_text(
            json.dumps({"version": 1, "groups": {"owner": annotations}}), encoding="utf-8"
        )
    return root


def test_preview_source_class_intersection_matches_export(workspace: Path, tmp_path: Path) -> None:
    selection = {"classes": ["alpha", "gamma"], "sources": ["first"]}
    result = training_dataset.preview(str(workspace), **selection)
    exported = training_dataset.export(str(workspace), str(tmp_path / "export"), **selection)

    assert result["totalImages"] == exported["images"] == 1
    assert result["totalBoxes"] == exported["boxes"] == 2
    assert result["classes"] == [
        {"label": "alpha", "images": 1, "boxes": 2, "workflowCount": 1, "notes": []}
    ]
    assert result["sources"] == [
        {"workflow": "first", "path": str(workspace / "first"), "examples": 2, "classes": ["alpha"]}
    ]
    assert result["ready"] is False
    assert all("beta" not in blocker and "gamma" not in blocker for blocker in result["blockers"])


@pytest.mark.parametrize("source", ["first", "nested/second"])
def test_source_filter_preserves_identical_boxes_from_each_source(
    workspace: Path, tmp_path: Path, source: str
) -> None:
    scan = training_dataset._scan(str(workspace))
    assert {item.name: item.examples for item in scan.workflows} == {"first": 4, "nested/second": 5}
    assert len(scan.examples) == 9
    selection = {"classes": ["alpha"], "sources": [source]}
    result = training_dataset.preview(str(workspace), **selection)
    exported = training_dataset.export(str(workspace), str(tmp_path / "export"), **selection)
    assert result["totalImages"] == exported["images"] == 1
    assert result["totalBoxes"] == exported["boxes"] == 2
    assert result["sources"] == [
        {"workflow": source, "path": str(workspace / source), "examples": 2, "classes": ["alpha"]}
    ]


def test_preview_deduplicates_repeated_entries_within_one_source(workspace: Path) -> None:
    path = workspace / "first" / "annotations.json"
    document = json.loads(path.read_text(encoding="utf-8"))
    document["groups"]["owner"].append(document["groups"]["owner"][0])
    path.write_text(json.dumps(document), encoding="utf-8")
    result = training_dataset.preview(str(workspace), classes=["alpha"], sources=["first"])
    assert result["totalImages"] == 1
    assert result["totalBoxes"] == 2
    assert result["samples"][0]["boxes"] == 2


def test_preview_counts_deduplicated_images_not_boxes(workspace: Path) -> None:
    result = training_dataset.preview(str(workspace), classes=["alpha"])
    assert result["totalImages"] == 1
    assert result["totalBoxes"] == 4
    assert result["classes"][0] == {
        "label": "alpha", "images": 1, "boxes": 4, "workflowCount": 2, "notes": []
    }
    assert len(result["samples"]) == 1
    assert result["samples"][0]["boxes"] == 4


def test_preview_thumbnails_exclude_unselected_annotations(workspace: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    original_thumbnail = training_dataset._thumbnail
    thumbnails: list[str] = []

    def thumbnail(path: str) -> training_dataset._SampleImage | None:
        thumbnails.append(path)
        return original_thumbnail(path)

    monkeypatch.setattr(training_dataset, "_thumbnail", thumbnail)
    result = training_dataset.preview(str(workspace), classes=["alpha"], sources=["nested/second"])
    sample, = result["samples"]
    assert sample["source"] == "nested/second/annotations/shared.png"
    assert sample["label"] == "alpha"
    assert sample["boxes"] == 2
    assert sample["boxList"] == [
        {"label": "alpha", "rect": [0.1, 0.1, 0.2, 0.2]},
        {"label": "alpha", "rect": [0.5, 0.1, 0.2, 0.2]},
    ]
    assert thumbnails == [str(workspace / "nested/second/annotations/shared.png")]


@pytest.mark.parametrize("selection", [{"classes": []}, {"sources": []}, {"classes": [], "sources": []}])
def test_preview_explicit_empty_selection_is_empty(workspace: Path, selection: dict[str, list[str]]) -> None:
    result = training_dataset.preview(str(workspace), **selection)
    assert result["totalImages"] == result["totalBoxes"] == 0
    assert result["classes"] == result["sources"] == result["samples"] == []
    assert result["ready"] is False
    assert result["blockers"]


def test_preview_unknown_selections_share_export_warnings(workspace: Path, tmp_path: Path) -> None:
    selection = {"classes": [" alpha ", "unknown"], "sources": ["first", "missing"]}
    result = training_dataset.preview(str(workspace), **selection)
    exported = training_dataset.export(str(workspace), str(tmp_path / "export"), **selection)
    for warning in ("类别「unknown」不在当前数据里，已忽略", "数据来源「missing」不存在，已忽略"):
        assert warning in result["warnings"]
        assert warning in exported["warnings"]
    assert result["totalBoxes"] == 2


def test_preview_default_and_explicit_none_are_compatible(workspace: Path) -> None:
    result = training_dataset.preview(str(workspace))
    assert result == training_dataset.preview(str(workspace), classes=None, sources=None)
    assert result["totalImages"] == 2
    assert result["totalBoxes"] == 9
    assert [item["label"] for item in result["classes"]] == ["alpha", "beta", "gamma"]


def _rpc_preview(workspace: Path, monkeypatch: pytest.MonkeyPatch, params: dict[str, Any]) -> dict[str, Any]:
    monkeypatch.setenv("GAMEPILOT_WORKSPACE_DIR", str(workspace))
    monkeypatch.setenv("GAMEPILOT_CONFIG_DIR", str(workspace.parent / "config"))
    output = io.StringIO()
    server = RpcServer(io.StringIO(), output)
    server.handle_line(json.dumps({"jsonrpc": "2.0", "id": 1, "method": METHOD_MODEL_DATASET_PREVIEW, "params": params}))
    return next(json.loads(line) for line in output.getvalue().splitlines() if json.loads(line).get("id") == 1)


def test_rpc_preview_normalizes_and_applies_selection(workspace: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    response = _rpc_preview(
        workspace, monkeypatch, {"classes": [" alpha ", "alpha", " "], "sources": [" nested/second "]}
    )
    assert "error" not in response, response
    result = response["result"]
    assert result["totalImages"] == 1 and result["totalBoxes"] == 2
    assert [item["workflow"] for item in result["sources"]] == ["nested/second"]


@pytest.mark.parametrize("key", ["classes", "sources"])
def test_rpc_preview_preserves_empty_arrays(workspace: Path, monkeypatch: pytest.MonkeyPatch, key: str) -> None:
    response = _rpc_preview(workspace, monkeypatch, {key: []})
    assert "error" not in response, response
    assert response["result"]["totalImages"] == response["result"]["totalBoxes"] == 0
    assert response["result"]["samples"] == []


@pytest.mark.parametrize("key", ["classes", "sources"])
@pytest.mark.parametrize("value", ["alpha", 1, {}, ["alpha", 1], [True]])
def test_rpc_preview_rejects_invalid_selection_types(
    workspace: Path, monkeypatch: pytest.MonkeyPatch, key: str, value: Any
) -> None:
    response = _rpc_preview(workspace, monkeypatch, {key: value})
    assert "error" in response, response
    assert f"{key} 必须是字符串数组" in response["error"]["message"]
