"""`training.dataset.load` 的真实进度（阶段 + 计数），不做假百分比。

覆盖：core progress 回调的阶段/去重计数/失败不发 complete；RPC requestId 通知契约；
旧调用（不带 requestId）不产生通知。
"""

from __future__ import annotations

import base64
import json
from pathlib import Path
from typing import Any

import cv2
import numpy as np
import pytest

from gamepilot import workspace
from gamepilot.config import config_dir
from gamepilot.core.training import training_datasets
from gamepilot.rpc import training
from gamepilot.rpc import training_datasets as dataset_rpc
from gamepilot.rpc.session import SessionManager

Progress = list[tuple[str, int | None, int | None]]


def png_data(color: int) -> str:
    ok, image = cv2.imencode(".png", np.full((8, 12, 3), color, np.uint8))
    assert ok
    return "data:image/png;base64," + base64.b64encode(image).decode("ascii")


def create_dataset(images: list[str], samples: list[dict[str, Any]] | None = None) -> str:
    dataset_id = training_datasets.create("progress")["id"]
    training_datasets.save(
        dataset_id,
        {
            "images": images,
            "annotations": [
                {"imageId": index, "label": "target", "rect": [0, 0, 0.5, 0.5], "width": 12, "height": 8}
                for index in range(len(images))
            ],
        },
        samples=samples,
    )
    return dataset_id


def asset_directory(dataset_id: str) -> Path:
    return Path(config_dir()) / "training-datasets" / dataset_id / "annotations"


def manifest_path(dataset_id: str) -> Path:
    return Path(config_dir()) / "training-datasets" / dataset_id / "dataset.json"


def snapshot_for(images: list[str]) -> dict[str, Any]:
    """RPC 保存要求非空标注；每张图给一个框。"""
    return {
        "images": images,
        "annotations": [
            {"imageId": index, "label": "target", "rect": [0, 0, 0.5, 0.5], "width": 12, "height": 8}
            for index in range(len(images))
        ],
    }


def collect(progress: list[tuple[str, int | None, int | None]]) -> Any:
    def record(phase: str, completed: int | None, total: int | None) -> None:
        progress.append((phase, completed, total))

    return record


def test_core_progress_reports_real_assets_and_complete() -> None:
    dataset_id = create_dataset([png_data(10), png_data(20), png_data(30)])
    events: Progress = []
    training_datasets.load(dataset_id, progress=collect(events))
    phases = [item[0] for item in events]
    assert phases[0] == training_datasets.PROGRESS_METADATA
    assert phases[-1] == training_datasets.PROGRESS_COMPLETE
    assert training_datasets.PROGRESS_RECORDINGS not in phases  # 没有录像资源就不报
    assets = [item for item in events if item[0] == training_datasets.PROGRESS_ASSETS]
    assert assets[0] == (training_datasets.PROGRESS_ASSETS, 0, 3)
    assert assets[-1] == (training_datasets.PROGRESS_ASSETS, 3, 3)
    assert [item[1] for item in assets] == [0, 1, 2, 3]
    assert all(item[2] == 3 for item in assets)
    assert events[-1] == (training_datasets.PROGRESS_COMPLETE, 3, 3)


def test_core_progress_counts_deduped_paths_once() -> None:
    """同样内容在图片与样本里重复出现：只算一次读取（与 load 的缓存口径一致）。"""
    same = png_data(40)
    dataset_id = create_dataset(
        [same, same],
        samples=[
            {
                "label": "target",
                "rect": [0, 0, 0.5, 0.5],
                "width": 12,
                "height": 8,
                "image": same,
            }
        ],
    )
    events: Progress = []
    training_datasets.load(dataset_id, progress=collect(events))
    assets = [item for item in events if item[0] == training_datasets.PROGRESS_ASSETS]
    assert assets[0] == (training_datasets.PROGRESS_ASSETS, 0, 1)
    assert {item[2] for item in assets} == {1}
    assert events[-1] == (training_datasets.PROGRESS_COMPLETE, 1, 1)


def test_deduplicated_asset_preserves_each_reference_data_url_prefix(monkeypatch) -> None:
    image = png_data(40)
    sample_image = image.replace("data:image/png;base64,", "data:image/x-png;base64,")
    dataset_id = create_dataset(
        [image],
        samples=[{"label": "target", "rect": [0, 0, 0.5, 0.5], "width": 12, "height": 8, "image": sample_image}],
    )
    reads = []
    original = Path.read_bytes

    def read(path):
        reads.append(path)
        return original(path)

    monkeypatch.setattr(Path, "read_bytes", read)
    events: Progress = []
    loaded = training_datasets.load(dataset_id, progress=collect(events))
    assert loaded["annotationSnapshot"]["images"] == [image]
    assert loaded["samples"][0]["image"] == sample_image
    assert len(reads) == 1
    assert events[-1] == (training_datasets.PROGRESS_COMPLETE, 1, 1)


def test_core_progress_marks_recordings_phase_without_fake_percent(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    dataset_id = create_dataset([png_data(50)])
    document = json.loads(manifest_path(dataset_id).read_text(encoding="utf-8"))
    document["recordingBundle"] = "recordings/whatever"
    manifest_path(dataset_id).write_text(json.dumps(document), encoding="utf-8")
    monkeypatch.setattr(
        training_datasets.training_dataset_recordings,
        "restore",
        lambda directory, document, session: (None, {}),
    )
    events: Progress = []
    training_datasets.load(dataset_id, progress=collect(events))
    phases = [item[0] for item in events]
    assert training_datasets.PROGRESS_RECORDINGS in phases
    assert phases.index(training_datasets.PROGRESS_RECORDINGS) < phases.index(training_datasets.PROGRESS_COMPLETE)
    recording = next(item for item in events if item[0] == training_datasets.PROGRESS_RECORDINGS)
    assert recording == (training_datasets.PROGRESS_RECORDINGS, None, None)


def test_core_progress_has_no_complete_when_load_fails() -> None:
    dataset_id = create_dataset([png_data(60), png_data(70)])
    victim = next(asset_directory(dataset_id).iterdir())
    victim.unlink()
    events: Progress = []
    with pytest.raises(OSError):
        training_datasets.load(dataset_id, progress=collect(events))
    assert training_datasets.PROGRESS_COMPLETE not in [item[0] for item in events]


class Server:
    def __init__(self) -> None:
        self.methods: dict[str, Any] = {}
        self.notifications: list[tuple[str, dict[str, Any]]] = []

    def method(self, name: str) -> Any:
        def register(handler: Any) -> Any:
            self.methods[name] = handler
            return handler

        return register

    def notify(self, method: str, params: dict[str, Any] | None = None) -> None:
        self.notifications.append((method, params or {}))


class NoSession(SessionManager):
    """真实媒体会话所有权，但不碰工作区/物理设备。"""

    def __init__(self) -> None:
        super().__init__(lambda *_: None)

    def _restore(self) -> None:
        pass

    def get(self, device_id: str) -> Any:
        pytest.fail(f"named datasets must not access physical device: {device_id}")


@pytest.fixture
def rpc(monkeypatch: pytest.MonkeyPatch) -> tuple[dict[str, Any], Server]:
    monkeypatch.setattr(workspace, "active_root", lambda: pytest.fail("must not inspect active workspace"))
    monkeypatch.setattr(training, "_dataset_root", lambda _: pytest.fail("must not inspect project"))
    server = Server()
    dataset_rpc.register(server, NoSession())
    return server.methods, server


def progress_events(server: Server) -> list[dict[str, Any]]:
    return [params for method, params in server.notifications if method == dataset_rpc.LOAD_PROGRESS_METHOD]


def test_rpc_load_emits_real_progress_with_request_id(rpc: tuple[dict[str, Any], Server]) -> None:
    methods, server = rpc
    created = methods["training.dataset.create"]({"name": "progress"})
    dataset_id = created["id"]
    methods["training.dataset.save"](
        {"id": dataset_id, "annotationSnapshot": snapshot_for([png_data(80), png_data(90)])}
    )
    server.notifications.clear()
    loaded = methods["training.dataset.load"]({"id": dataset_id, "requestId": "req-1"})
    assert loaded["mediaSessionId"].startswith("dataset-media:")
    events = progress_events(server)
    assert events, "带 requestId 必须收到真实进度通知"
    assert all(item["requestId"] == "req-1" for item in events)
    assert all(item["datasetId"] == dataset_id for item in events)
    assert next(item["phase"] for item in events) == training_datasets.PROGRESS_METADATA
    assets = [item for item in events if item["phase"] == training_datasets.PROGRESS_ASSETS]
    assert assets[0]["completed"] == 0
    assert assets[-1]["completed"] == assets[-1]["total"] == 2
    assert events[-1]["phase"] == training_datasets.PROGRESS_COMPLETE
    assert events[-1]["completed"] == events[-1]["total"] == 2


def test_rpc_load_without_request_id_stays_silent(rpc: tuple[dict[str, Any], Server]) -> None:
    methods, server = rpc
    dataset_id = methods["training.dataset.create"]({"name": "silent"})["id"]
    methods["training.dataset.save"]({"id": dataset_id, "annotationSnapshot": snapshot_for([png_data(100)])})
    server.notifications.clear()
    methods["training.dataset.load"]({"id": dataset_id})
    assert progress_events(server) == []


def test_rpc_load_failure_emits_no_complete(rpc: tuple[dict[str, Any], Server]) -> None:
    methods, server = rpc
    created = methods["training.dataset.create"]({"name": "broken"})
    dataset_id = created["id"]
    methods["training.dataset.save"]({"id": dataset_id, "annotationSnapshot": snapshot_for([png_data(110)])})
    next(asset_directory(dataset_id).iterdir()).unlink()
    server.notifications.clear()
    with pytest.raises(OSError):
        methods["training.dataset.load"]({"id": dataset_id, "requestId": "req-fail"})
    phases = [item["phase"] for item in progress_events(server)]
    assert phases
    assert training_datasets.PROGRESS_COMPLETE not in phases
