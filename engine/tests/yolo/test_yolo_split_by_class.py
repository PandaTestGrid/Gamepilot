"""Class-specific automation targets are created as one validated graph transaction."""

from __future__ import annotations

import base64
import io
from pathlib import Path

import cv2
import numpy as np
import pytest

from gamepilot.core.graph import Edge, Node
from gamepilot.core.training import training_dataset
from gamepilot.devices.synthetic_test import SyntheticController
from gamepilot.project import Project
from gamepilot.rpc.stdio import RpcServer
from gamepilot.session import DeviceSession
from gamepilot.sessions import yolo as yolo_service


@pytest.fixture
def session(tmp_path, monkeypatch):
    monkeypatch.setenv("GAMEPILOT_CONFIG_DIR", str(tmp_path / ".config"))
    monkeypatch.setenv("GAMEPILOT_WORKSPACE_DIR", str(tmp_path / ".workspaces"))
    server = RpcServer(io.StringIO(), io.StringIO())
    server.sessions.use_project(str(tmp_path))
    value = DeviceSession("synthetic:split", SyntheticController(), Project(root=str(tmp_path)).ensure(), server.notify)
    value.last_frame = np.full((20, 30, 3), 67, dtype=np.uint8)
    server.sessions.sessions[value.device_id] = value
    yield value
    server.sessions.stop_all()


def sample(label, rect=None):
    return {"label": label, "rect": rect or [0.1, 0.2, 0.3, 0.4]}


def spec(examples, **kwargs):
    return {
        "type": "yolo",
        "examples": examples,
        "splitByClass": True,
        "threshold": 0.42,
        "imgsz": 960,
        "search": "full",
        "tile": True,
        "tile_size": 640,
        **kwargs,
    }


def files(session):
    return {
        p.relative_to(session.project.root).as_posix(): p.read_bytes()
        for p in Path(session.project.root).rglob("*.png")
    }


def test_create_groups_trimmed_labels_without_container_and_dataset_is_multiclass(session):
    result = session.add_recognizer(
        "ai_1",
        spec([sample(" 敌人 "), sample("宝箱"), sample("敌人", [0.5, 0.5, 0.2, 0.2])], classes=["unwanted text"]),
    )
    assert result["labels"] == ["敌人", "宝箱"]
    assert result["label"] == "敌人"
    assert set(session.graph.specs) == {"敌人", "宝箱"}
    for name, count in [("敌人", 2), ("宝箱", 1)]:
        target = session.graph.specs[name]
        assert target["classes"] == []
        assert "splitByClass" not in target
        assert len(target["examples"]) == count
        assert {item["label"] for item in target["examples"]} == {name}
        assert target["threshold"] == 0.42 and target["imgsz"] == 960 and target["tile"] is True
        assert target["search"] == "full"
        for item in target["examples"]:
            assert np.all(cv2.imread(str(Path(session.project.root) / item["template"])) == 67)
    dataset = training_dataset.preview(session.project.root)
    # Per-class references remain inference material, never implicit training labels.
    assert dataset["totalImages"] == 0
    assert dataset["totalBoxes"] == 0
    assert dataset["classes"] == []


def test_empty_class_falls_back_to_original_label(session):
    result = session.add_recognizer("fallback", spec([sample("   ")]))
    assert result["labels"] == ["fallback"]
    assert session.graph.specs["fallback"]["examples"][0]["label"] == "fallback"


def test_update_preserves_container_identity_and_reference_data(session):
    session.add_recognizer("ai_1", {"type": "yolo", "examples": [sample("敌人"), sample("宝箱")]})
    session.graph.upsert_node(Node(id="main", name="主界面", enter=["ai_1"]))
    session.graph.upsert_node(Node(id="next", name="下一屏"))
    session.graph.add_edge(
        Edge(id="click", src="main", dst="next", when="ai_1", action={"type": "click", "target": "ai_1"})
    )
    session.graph.save()
    before = session.graph.to_dict()
    result = session.recognizer_update("ai_1", {"splitByClass": True}, "ignored-rename")
    assert result["label"] == "ai_1"
    assert result["labels"] == ["敌人", "宝箱"]
    assert set(session.graph.specs) == {"ai_1", "敌人", "宝箱"}
    assert len(session.graph.specs["ai_1"]["examples"]) == 2
    assert session.graph.to_dict().get("nodes") == before.get("nodes")
    assert session.graph.to_dict().get("edges") == before.get("edges")
    assert result["graph"]["recognizers"] == session.graph.to_dict()["recognizers"]
    assert (
        session.graph.specs["敌人"]["examples"][0]["template"] == session.graph.specs["ai_1"]["examples"][0]["template"]
    )


def test_update_original_class_becomes_only_its_own_examples(session):
    session.add_recognizer("敌人", {"type": "yolo", "examples": [sample("敌人"), sample("宝箱")]})
    result = session.recognizer_update("敌人", {"splitByClass": True})
    assert result["labels"] == ["敌人", "宝箱"]
    assert len(session.graph.specs["敌人"]["examples"]) == 1
    assert {x["label"] for x in session.graph.specs["敌人"]["examples"]} == {"敌人"}


@pytest.mark.parametrize("update", [False, True])
def test_conflict_in_later_group_has_no_partial_graph_or_asset_writes(session, update):
    session.add_recognizer("taken", {"type": "yolo", "classes": ["taken"]})
    if update:
        session.add_recognizer("ai_1", {"type": "yolo", "examples": [sample("old")]})
    before = session.graph.to_dict()
    images = files(session)
    with pytest.raises(ValueError, match="同名"):
        if update:
            session.recognizer_update("ai_1", spec([sample("new"), sample("taken")]))
        else:
            session.add_recognizer("ai_1", spec([sample("new"), sample("taken")]))
    assert session.graph.to_dict() == before
    assert files(session) == images


@pytest.mark.parametrize("options", [{"threshold": 2}, {"imgsz": 12}])
def test_invalid_spec_is_validated_before_image_write(session, options):
    with pytest.raises(ValueError):
        session.add_recognizer("ai_1", spec([sample("new")], **options))
    assert not session.graph.specs
    assert not files(session)


def test_invalid_later_label_is_atomic(session):
    with pytest.raises(ValueError):
        session.add_recognizer("ai_1", spec([sample("new"), sample("../bad")]))
    assert not session.graph.specs
    assert not files(session)


def test_frozen_image_preserved_in_split_without_live_frame(session):
    ok, encoded = cv2.imencode(".png", np.full((20, 30, 3), 129, dtype=np.uint8))
    assert ok
    image = "data:image/png;base64," + base64.b64encode(encoded).decode("ascii")
    session.last_frame = None
    session.add_recognizer("ai_1", spec([{**sample("target"), "image": image}]))
    assert np.all(
        cv2.imread(str(Path(session.project.root) / session.graph.specs["target"]["examples"][0]["template"])) == 129
    )


@pytest.mark.parametrize("bad_rect", [None, [0, 0, 0, 1], [0, 0, float("nan"), 1]])
def test_invalid_rect_never_writes_assets(session, bad_rect):
    with pytest.raises((ValueError, TypeError)):
        session.add_recognizer("ai_1", spec([sample("new"), {"label": "bad", "rect": bad_rect}]))
    assert not session.graph.specs
    assert not files(session)


def test_write_failure_removes_all_new_images_and_leaves_graph_intact(session, monkeypatch):
    before = session.graph.to_dict()
    real_write = yolo_service.write_image_file
    count = 0

    def fail_second(path, image, **kwargs):
        nonlocal count
        count += 1
        if count == 1:
            return real_write(path, image, **kwargs)
        raise OSError("磁盘写入被拦截")

    monkeypatch.setattr(yolo_service, "write_image_file", fail_second)
    with pytest.raises(RuntimeError, match="保存失败"):
        session.add_recognizer("ai_1", spec([sample("first"), sample("second")]))
    assert session.graph.to_dict() == before
    assert not files(session)


def test_missing_old_image_in_later_group_prevents_all_writes(session):
    session.add_recognizer("old", {"type": "yolo", "examples": [sample("first"), sample("second")]})
    image = session.graph.specs["old"]["examples"][1]["template"]
    (Path(session.project.root) / image).unlink()
    before = session.graph.to_dict()
    images = files(session)
    with pytest.raises(RuntimeError, match="缺失"):
        session.recognizer_update("old", {"splitByClass": True})
    assert session.graph.to_dict() == before
    assert files(session) == images


def test_unsplit_create_remains_legacy_container(session):
    session.add_recognizer("ai_1", {"type": "yolo", "examples": [sample("敌人"), sample("宝箱")]})
    assert set(session.graph.specs) == {"ai_1"}
