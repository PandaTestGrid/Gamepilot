"""Independent YOLOE preview must not select/stop/configure the runtime model."""

from __future__ import annotations

import io
import json
import threading
from pathlib import Path
from unittest.mock import Mock

import numpy as np
import pytest

from gamepilot.core.yolo import yolo, yolo_component
from gamepilot.devices.synthetic_test import SyntheticController
from gamepilot.project import Project
from gamepilot.rpc.stdio import RpcServer
from gamepilot.session import DeviceSession


@pytest.fixture()
def installed(tmp_path, monkeypatch):
    directory = tmp_path / "models"
    directory.mkdir()
    for name in ("yoloe-a.pt", "yoloe-b.pt", "detect.pt"):
        (directory / name).write_bytes(b"model")
    # 模型类型只认登记：提示模型 prompt，固定类别模型 fixed（不再按文件名猜）。
    (directory / "yoloe-a.json").write_text(json.dumps({"modelType": "prompt"}), encoding="utf-8")
    (directory / "yoloe-b.json").write_text(json.dumps({"modelType": "prompt"}), encoding="utf-8")
    (directory / "detect.json").write_text(
        json.dumps({"modelType": "fixed", "classes": ["enemy"]}), encoding="utf-8"
    )
    monkeypatch.setattr(yolo_component, "model_dir", lambda: directory)
    monkeypatch.setattr(yolo_component, "selected_model", lambda: "detect.pt")
    save = Mock(side_effect=AssertionError("must not persist selected model"))
    monkeypatch.setattr(yolo_component, "save_selected_model", save)
    yield directory, save
    yolo.YOLO_ASSIST_POOL.shutdown()


def test_pool_override_is_isolated_and_reused(installed, monkeypatch):
    _directory, save = installed
    pool = yolo.YoloAssistPool()
    runtime = yolo.YoloManager()
    runtime._result = ([{"class": "runtime"}], 4)
    runtime._preview_at = 123.0
    sentinel = Mock()
    runtime._proc = sentinel
    with pool.lease("yoloe-a.pt") as assist:
        assert assist is not runtime
        assert assist._worker_env()["GAMEPILOT_YOLO_MODEL"] == "yoloe-a.pt"
        assert assist._active_configs is not runtime._active_configs
        assert assist._result is None
        stop = Mock()
        monkeypatch.setattr(assist, "shutdown", stop)
        with pytest.raises(RuntimeError, match="全局模型"):
            assist.set_model("detect.pt")
    with pool.lease("yoloe-a.pt") as same:
        assert same is assist
    with pool.lease("yoloe-b.pt") as replacement:
        assert replacement is not assist
        stop.assert_called_once()
    pool.shutdown()
    assert pool._manager is None
    assert runtime._proc is sentinel
    assert runtime._model_selected == "detect.pt"
    assert runtime._result == ([{"class": "runtime"}], 4)
    assert runtime._preview_at == 123.0
    assert yolo_component.selected_model() == "detect.pt"
    save.assert_not_called()


@pytest.mark.parametrize(
    "name",
    [
        "",
        " ",
        "../yoloe-a.pt",
        "sub/yoloe-a.pt",
        r"sub\yoloe-a.pt",
        "C:yoloe-a.pt",
        "/yoloe-a.pt",
        "x.onnx",
        "missing.pt",
        "detect.pt",
        None,
        1,
    ],
)
def test_reject_invalid_or_non_visual_models(installed, name):
    pool = yolo.YoloAssistPool()
    with pytest.raises((ValueError, RuntimeError)), pool.lease(name):
        pytest.fail("invalid model leased")
    assert pool._manager is None


def test_shutdown_waits_for_active_aux_lease(installed):
    pool = yolo.YoloAssistPool()
    begun = threading.Event()
    done = threading.Event()

    def close():
        begun.set()
        pool.shutdown()
        done.set()

    with pool.lease("yoloe-a.pt"):
        thread = threading.Thread(target=close)
        thread.start()
        assert begun.wait(1)
        assert not done.is_set()
    thread.join(2)
    assert done.is_set()
    assert pool._manager is None


def test_aux_worker_spawn_gets_override_without_stopping_runtime(installed, monkeypatch):
    _directory, save = installed
    pool = yolo.YoloAssistPool()
    proc = Mock()
    proc.poll.return_value = None
    spawn = Mock(return_value=proc)
    stop = Mock()
    monkeypatch.setattr(yolo, "spawn_worker", spawn)
    monkeypatch.setattr(yolo, "stop_worker", stop)
    monkeypatch.setattr(yolo, "_read", lambda *_: {"type": "ready", "device": "cuda"})
    runtime_proc = yolo.YOLO_MANAGER._proc
    selected = yolo.YOLO_MANAGER._model_selected
    with pool.lease("yoloe-a.pt") as assist:
        assist._spawn()
        assert assist.device == "cuda"
        assert spawn.call_args.kwargs["env"]["GAMEPILOT_YOLO_MODEL"] == "yoloe-a.pt"
    pool.shutdown()
    stop.assert_called_once_with(proc)
    assert yolo.YOLO_MANAGER._proc is runtime_proc
    assert yolo.YOLO_MANAGER._model_selected == selected
    save.assert_not_called()


def test_assist_warmup_loads_model_once(installed, monkeypatch):
    """切到本地 YOLOE 时预热：只创建一次 worker，之后复用；不跑推理、不改全局模型。"""
    _directory, save = installed
    created = []

    class FakeManager:
        def __init__(self, model=None):
            self.model = model
            self.warmed = 0
            self.device = "cpu"
            created.append(self)

        def warmup(self):
            self.warmed += 1

        def shutdown(self):
            pass

    monkeypatch.setattr(yolo, "YoloManager", FakeManager)
    pool = yolo.YoloAssistPool()
    assert pool.warmup("yoloe-a.pt")["model"] == "yoloe-a.pt"
    pool.warmup("yoloe-a.pt")
    assert len(created) == 1
    assert created[0].warmed == 2
    save.assert_not_called()
    pool.shutdown()


def test_file_change_replaces_aux_cache(installed, monkeypatch):
    directory, _ = installed
    pool = yolo.YoloAssistPool()
    with pool.lease("yoloe-a.pt") as old:
        stop = Mock()
        monkeypatch.setattr(old, "shutdown", stop)
    (directory / "yoloe-a.pt").write_bytes(b"replacement")
    with pool.lease("yoloe-a.pt") as new:
        assert new is not old
    stop.assert_called_once()
    pool.shutdown()


def test_rpc_assist_preview_never_touches_runtime(installed, tmp_path, monkeypatch):
    monkeypatch.setenv("GAMEPILOT_CONFIG_DIR", str(tmp_path / ".config"))
    monkeypatch.setenv("GAMEPILOT_WORKSPACE_DIR", str(tmp_path / ".workspaces"))
    output = io.StringIO()
    server = RpcServer(io.StringIO(), output)
    server.sessions.use_project(str(tmp_path))
    session = DeviceSession(
        "synthetic:assist", SyntheticController(), Project(root=str(tmp_path)).ensure(), server.notify
    )
    session.last_frame = np.zeros((16, 24, 3), dtype=np.uint8)
    server.sessions.sessions[session.device_id] = session
    runtime_preview = Mock(side_effect=AssertionError("runtime preview must not be called"))
    monkeypatch.setattr(yolo.YOLO_MANAGER, "preview", runtime_preview)
    aux_preview = Mock(
        return_value=(
            [
                {"class": "骑马", "conf": 0.99, "bbox": [2, 3, 4, 5]},
                {"class": "enemy", "conf": 0.9, "bbox": [1, 2, 3, 4]},
            ],
            1.0,
            2.0,
        )
    )
    monkeypatch.setattr(yolo.YoloManager, "preview", aux_preview)
    params = {
        "deviceId": session.device_id,
        "previewId": "same",
        "assistModel": "yoloe-a.pt",
        "examples": [{"rect": [0.1, 0.1, 0.2, 0.2], "label": "enemy"}],
    }

    def call(extra):
        output.seek(0)
        output.truncate(0)
        server.handle_line(
            json.dumps({"jsonrpc": "2.0", "id": 1, "method": "recognizer.preview", "params": {**params, **extra}})
        )
        return next(json.loads(line) for line in output.getvalue().splitlines() if json.loads(line).get("id") == 1)

    try:
        reply = call({})
        assert [det["class"] for det in reply["result"]["dets"]] == ["enemy"]
        # 冻结预览会把帧存进会话缓存（同一 previewId 复用）；此时断言缓存已写入。
        assert session._preview_frames
        assert all(not key.startswith("runtime") for key in session._preview_frames)
        # Both live and exact-frame previews must reject unrelated fixed-model classes.
        # 实时预览（freeze=False）按设计会清掉同 previewId 的冻结帧，不能再依赖它。
        live = call({"freeze": False})
        assert [det["class"] for det in live["result"]["dets"]] == ["enemy"]
        assert reply["result"]["width"] == 24
        assert yolo.YOLO_ASSIST_POOL._manager._model_selected == "yoloe-a.pt"
        reference = aux_preview.call_args.args[1][0]["path"]
        assert ".ai-preview" in reference
        assert len(reference) < 260
        assert Path(reference).is_file()
        import base64

        import cv2

        ok, encoded = cv2.imencode(".png", np.full((12, 18, 3), 90, dtype=np.uint8))
        assert ok
        target = "data:image/png;base64," + base64.b64encode(encoded).decode("ascii")
        explicit = call({"targetImage": target, "targetId": "history:7"})
        assert explicit["result"]["targetId"] == "history:7"
        assert explicit["result"]["width"] == 18
        assert np.all(aux_preview.call_args.args[0] == 90)
        changed_reference = aux_preview.call_args.args[1][0]["path"]
        assert changed_reference != reference
        count = aux_preview.call_count
        assert "error" in call({"targetImage": "data:image/png;base64,garbage"})
        assert aux_preview.call_count == count
        runtime_preview.assert_not_called()
        installed[1].assert_not_called()
        for bad in (None, [], 1, "", "detect.pt", "../yoloe-a.pt"):
            assert "error" in call({"assistModel": bad})
        aux_preview.side_effect = RuntimeError("worker refused")
        assert "辅助模型预览失败" in call({})["error"]["message"]
        assert yolo.YOLO_ASSIST_POOL._manager is None
    finally:
        server.sessions.stop_all()
    assert yolo.YOLO_ASSIST_POOL._manager is None
