"""Named datasets persist without resolving sessions, workspaces, or samples."""

from __future__ import annotations

import base64
import json
import uuid
from pathlib import Path
from typing import Any

import cv2
import numpy as np
import pytest

from gamepilot import workspace
from gamepilot.config import config_dir
from gamepilot.core import workflow_annotations
from gamepilot.core.training import training_datasets, training_snapshot
from gamepilot.rpc import training
from gamepilot.rpc.session import SessionManager


class Server:
    def __init__(self) -> None:
        self.methods: dict[str, Any] = {}

    def method(self, name: str) -> Any:
        def register(handler: Any) -> Any:
            self.methods[name] = handler
            return handler

        return register


class NoSession(SessionManager):
    """Real media ownership, but forbid physical sessions and workspace restore."""

    def __init__(self) -> None:
        super().__init__(lambda *_: None)

    def _restore(self) -> None:
        pass

    def get(self, device_id: str) -> Any:
        pytest.fail(f"named datasets must not access physical device: {device_id}")


@pytest.fixture
def rpc(monkeypatch: pytest.MonkeyPatch) -> dict[str, Any]:
    monkeypatch.setattr(workspace, "active_root", lambda: pytest.fail("must not inspect active workspace"))
    monkeypatch.setattr(training, "_dataset_root", lambda _: pytest.fail("must not inspect project"))
    server = Server()
    training.register(server, NoSession())
    return server.methods


def snapshot() -> dict[str, Any]:
    ok, image = cv2.imencode(".png", np.full((24, 32, 3), 127, np.uint8))
    assert ok
    data = "data:image/png;base64," + base64.b64encode(image).decode("ascii")
    return {
        "images": [data],
        "annotations": [
            {"imageId": 0, "label": label, "rect": [0, 0, 0.5, 0.5], "width": 32, "height": 24}
            for label in ("one", "two")
        ],
    }


def test_rpc_roundtrip_durable_and_metadata_only(rpc: dict[str, Any], monkeypatch: pytest.MonkeyPatch) -> None:
    assert rpc["training.dataset.list"]({}) == {"datasets": []}
    created = rpc["training.dataset.create"]({"name": "  durable  "})
    dataset_id = created["id"]
    assert str(uuid.UUID(dataset_id)) == dataset_id
    assert created == {"id": dataset_id, "name": "durable", "images": [], "annotations": []}
    empty = {"images": [], "annotations": []}
    assert rpc["training.dataset.load"]({"id": dataset_id})["annotationSnapshot"] == empty
    raw = snapshot()
    # Saving must never load/serialize image payloads back into the reply.
    with monkeypatch.context() as patch:
        patch.setattr(training_datasets, "load", lambda _: pytest.fail("save must not call load"))
        saved = rpc["training.dataset.save"]({"id": dataset_id, "annotationSnapshot": raw})
    assert saved == {"id": dataset_id, "name": "durable", "images": 1, "boxes": 2}
    manifest = Path(config_dir()) / "training-datasets" / dataset_id / "dataset.json"
    document = json.loads(manifest.read_text(encoding="utf-8"))
    assert raw["images"][0] not in manifest.read_text(encoding="utf-8")
    assert len(list((manifest.parent / "annotations").iterdir())) == 1
    assert document["annotations"] == raw["annotations"]
    # Registering a fresh handler set must find the same on-disk dataset.
    server = Server()
    training.register(server, NoSession())
    loaded = server.methods["training.dataset.load"]({"id": dataset_id})
    assert loaded == {"id": dataset_id, "name": "durable", "annotationSnapshot": raw,
                      "deviceId": loaded["mediaSessionId"], "mediaSessionId": loaded["mediaSessionId"]}
    assert loaded["mediaSessionId"].startswith("dataset-media:")
    training_snapshot.parse(loaded["annotationSnapshot"])
    assert rpc["training.dataset.list"]({}) == {
        "datasets": [{**saved, "updatedAt": document["updatedAt"]}],
    }
    assert rpc["training.dataset.save"]({"id": dataset_id, "annotationSnapshot": empty}) == {
        "id": dataset_id, "name": "durable", "images": 0, "boxes": 0,
    }
    assert rpc["training.dataset.load"]({"id": dataset_id})["annotationSnapshot"] == empty
    assert rpc["training.dataset.list"]({})["datasets"][0]["boxes"] == 0


def test_no_workflow_scan_or_reference_import(rpc: dict[str, Any], tmp_path: Path) -> None:
    old = tmp_path / "workflow"
    raw = snapshot()
    workflow_annotations.save(str(old), "legacy", [{
        "label": "legacy", "image": raw["images"][0], "rect": [0, 0, 1, 1],
    }])
    (old / "graph.json").write_text('{"references": ["sample"]}', encoding="utf-8")
    before = {path: path.read_bytes() for path in old.rglob("*") if path.is_file()}
    created = rpc["training.dataset.create"]({"name": "new"})
    assert [item["id"] for item in rpc["training.dataset.list"]({})["datasets"]] == [created["id"]]
    assert rpc["training.dataset.load"]({"id": created["id"]})["annotationSnapshot"] == {
        "images": [], "annotations": [],
    }
    assert before == {path: path.read_bytes() for path in old.rglob("*") if path.is_file()}


@pytest.mark.parametrize("bad", [None, {}, {"images": [], "annotations": [], "samples": []},
                                  {"images": [], "annotations": [{}]},
                                  {"images": ["bad"], "annotations": []}])
def test_invalid_snapshot_does_not_replace_dataset(bad: object) -> None:
    created = training_datasets.create("saved")
    training_datasets.save(created["id"], snapshot())
    before = training_datasets.load(created["id"])
    with pytest.raises(ValueError):
        training_datasets.save(created["id"], bad)
    assert training_datasets.load(created["id"]) == before


@pytest.mark.parametrize("dataset_id", ["../escape", "", "../../config", "not-uuid", str(uuid.uuid4())])
def test_invalid_or_missing_id(dataset_id: str) -> None:
    with pytest.raises(ValueError):
        training_datasets.load(dataset_id)
    with pytest.raises(ValueError):
        training_datasets.save(dataset_id, {"images": [], "annotations": []})


@pytest.mark.parametrize("name", [None, 1, "", "  "])
def test_invalid_name(name: object) -> None:
    with pytest.raises(ValueError):
        training_datasets.create(name)


def test_failed_manifest_replace_keeps_previous_snapshot(monkeypatch: pytest.MonkeyPatch) -> None:
    dataset_id = training_datasets.create("atomic")["id"]
    raw = snapshot()
    training_datasets.save(dataset_id, raw)
    directory = Path(config_dir()) / "training-datasets" / dataset_id
    before = (directory / "dataset.json").read_bytes()
    original = training_datasets.os.replace

    def fail_manifest(source: Any, target: Any) -> None:
        if Path(target).name == "dataset.json":
            raise OSError("injected replace failure")
        original(source, target)

    monkeypatch.setattr(training_datasets.os, "replace", fail_manifest)
    with pytest.raises(OSError, match="injected"):
        training_datasets.save(dataset_id, {"images": [], "annotations": []})
    assert (directory / "dataset.json").read_bytes() == before
    assert not list(directory.glob("*.tmp"))
    assert training_datasets.load(dataset_id)["annotationSnapshot"] == raw


def test_sample_fields_rejected_without_mutating_saved_data() -> None:
    dataset_id = training_datasets.create("annotations only")["id"]
    raw = snapshot()
    training_datasets.save(dataset_id, raw)
    bad = snapshot()
    bad["annotations"][0]["samples"] = ["reference"]
    with pytest.raises(ValueError):
        training_datasets.save(dataset_id, bad)
    assert training_datasets.load(dataset_id)["annotationSnapshot"] == raw


def test_pooled_images_preserved_and_assets_reused() -> None:
    dataset_id = training_datasets.create("pooled")["id"]
    raw = snapshot()
    raw["images"].append(raw["images"][0])
    raw["annotations"][1]["imageId"] = 1
    assert training_datasets.save(dataset_id, raw)["images"] == 2
    assert training_datasets.load(dataset_id)["annotationSnapshot"] == raw
    training_datasets.save(dataset_id, raw)
    assets = Path(config_dir()) / "training-datasets" / dataset_id / "annotations"
    assert len(list(assets.iterdir())) == 1


def test_recording_frame_sources_survive_save_and_load(rpc: dict[str, Any]) -> None:
    dataset_id = rpc["training.dataset.create"]({"name": "frames"})["id"]
    raw = snapshot()
    raw["images"] = raw["images"] * 2
    raw["annotations"][1]["imageId"] = 1
    sources = [{"recordingId": "rec-1", "frameIndex": 7}, None]
    rpc["training.dataset.save"]({"id": dataset_id, "annotationSnapshot": raw, "imageSources": sources})
    loaded = rpc["training.dataset.load"]({"id": dataset_id})["annotationSnapshot"]
    # 录像帧记着自己是哪段录像的第几帧；纯图片那张是 null
    assert loaded["sources"] == [{"recordingId": "rec-1", "frameIndex": 7}, None]
    assert loaded["annotations"] == raw["annotations"]
    # 不带来源重新保存后，数据集回到纯图片
    rpc["training.dataset.save"]({"id": dataset_id, "annotationSnapshot": raw})
    assert "sources" not in rpc["training.dataset.load"]({"id": dataset_id})["annotationSnapshot"]


@pytest.mark.parametrize(
    "bad",
    [
        [{"recordingId": "rec-1", "frameIndex": 0}, {"recordingId": "rec-1", "frameIndex": 1}],  # 数量不一致
        [{"recordingId": "rec-1"}],  # 缺 frameIndex
        [{"recordingId": "", "frameIndex": 0}],  # 空 recordingId
        [{"recordingId": "rec-1", "frameIndex": -1}],  # 负帧号
        [{"recordingId": "rec-1", "frameIndex": True}],  # 布尔不是整数
        "not-a-list",
    ],
)
def test_invalid_image_sources_do_not_replace_dataset(bad: object) -> None:
    dataset_id = training_datasets.create("bad sources")["id"]
    raw = snapshot()
    training_datasets.save(dataset_id, raw)
    before = training_datasets.load(dataset_id)
    with pytest.raises(ValueError):
        training_datasets.save(dataset_id, raw, image_sources=bad)
    assert training_datasets.load(dataset_id) == before


def test_template_samples_survive_save_and_load(rpc: dict[str, Any]) -> None:
    """YOLOE 模板随数据集保存：重开数据集后还能继续用（带参考图与所属帧）。"""
    dataset_id = rpc["training.dataset.create"]({"name": "samples"})["id"]
    image = snapshot()["images"][0]
    samples = [
        {
            "label": "河马",
            "rect": [0.1, 0.1, 0.2, 0.2],
            "width": 32,
            "height": 24,
            "image": image,
            "source": {"recordingId": "rec-1", "frameIndex": 10},
        },
        {"label": "河马", "rect": [0.2, 0.2, 0.3, 0.3], "width": 32, "height": 24, "image": image},
    ]
    rpc["training.dataset.save"](
        {"id": dataset_id, "annotationSnapshot": {"images": [], "annotations": []}, "samples": samples}
    )
    loaded = rpc["training.dataset.load"]({"id": dataset_id})
    assert loaded["annotationSnapshot"] == {"images": [], "annotations": []}
    assert [(item["label"], item["rect"], item.get("source")) for item in loaded["samples"]] == [
        ("河马", [0.1, 0.1, 0.2, 0.2], {"recordingId": "rec-1", "frameIndex": 10}),
        ("河马", [0.2, 0.2, 0.3, 0.3], None),
    ]
    assert [item["image"] for item in loaded["samples"]] == [image, image]


@pytest.mark.parametrize(
    "bad",
    [
        "not-a-list",
        [{}],
        [{"label": "", "rect": [0, 0, 1, 1], "width": 1, "height": 1, "image": "data:image/png;base64,AA=="}],
        [{"label": "a", "rect": [0, 0, 1], "width": 1, "height": 1, "image": "data:image/png;base64,AA=="}],
        [{"label": "a", "rect": [0, 0, 1, 1], "width": 1, "height": 1, "image": "nope"}],
        [
            {
                "label": "a",
                "rect": [0, 0, 1, 1],
                "width": 1,
                "height": 1,
                "image": "data:image/png;base64,AA==",
                "source": {"recordingId": "rec-1"},
            }
        ],
    ],
)
def test_invalid_samples_do_not_replace_dataset(bad: object) -> None:
    dataset_id = training_datasets.create("bad samples")["id"]
    raw = snapshot()
    training_datasets.save(dataset_id, raw)
    before = training_datasets.load(dataset_id)
    with pytest.raises(ValueError):
        training_datasets.save(dataset_id, raw, samples=bad)
    assert training_datasets.load(dataset_id) == before


