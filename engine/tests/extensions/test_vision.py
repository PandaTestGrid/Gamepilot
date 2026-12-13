from __future__ import annotations

import threading
import time
from concurrent.futures import ThreadPoolExecutor
from types import SimpleNamespace

import numpy as np
import pytest
from gomoku_synth import render_scene
from test_extensions import Models, package

from gamepilot.core.classifier import classifier_runtime
from gamepilot.core.extensions import Extensions, newvision
from gamepilot.core.extensions.newvision import VisionService


class Model:
    def __init__(self, *, model):
        self.name = model
        self.stopped = False
        self.crops = []

    def preview(self, image, examples, **kwargs):
        self.crops.append(image.shape)
        assert examples == []
        return [{"class": "A", "conf": 0.9, "bbox": [2, 3, 12, 13]}], 0, 1

    def shutdown(self):
        self.stopped = True


@pytest.fixture
def vision(tmp_path, monkeypatch):
    for name in ("cards.pt", "prompt.pt", "unknown.pt"):
        (tmp_path / name).write_bytes(b"model")
    monkeypatch.setattr(newvision.yolo_component, "model_dir", lambda: tmp_path)
    monkeypatch.setattr(newvision.yolo_component, "list_models", lambda: ["cards.pt", "prompt.pt", "unknown.pt"])
    monkeypatch.setattr(
        newvision.yolo_models,
        "read_meta",
        lambda directory, name: {
            "cards.pt": {"registered": True, "modelType": "fixed", "classes": ["A", "K"]},
            "prompt.pt": {"registered": True, "modelType": "prompt", "classes": []},
        }.get(name),
    )
    monkeypatch.setattr(classifier_runtime, "list_classifiers", lambda: [])
    session = SimpleNamespace(
        lock=threading.RLock(),
        last_frame=np.zeros((100, 200, 3), dtype=np.uint8),
        controller=SimpleNamespace(display_name="Device"),
    )
    sessions = SimpleNamespace(sessions={"dev": session}, get=lambda ident: {"dev": session}[ident])
    return VisionService(sessions, factory=Model)


def test_models_devices_capture_identity(vision):
    assert vision.models() == {
        "models": [{"id": "cards.pt", "name": "cards.pt", "classes": ["A", "K"], "role": "detector"}],
        "classifiers": [],
    }
    assert vision.devices() == {"devices": [{"id": "dev", "name": "Device"}]}
    first = vision.capture({"deviceId": "dev"})
    assert first["width"] == 200 and first["height"] == 100
    assert first["imageBase64"] and not first["imageBase64"].startswith("data:")
    assert first["frameId"] == vision.capture({"deviceId": "dev"})["frameId"]
    vision.sessions.sessions["dev"].last_frame[0, 0] = 255
    assert first["frameId"] != vision.capture({"deviceId": "dev"})["frameId"]


def test_chess_returns_the_frame_even_when_the_screen_has_no_board(vision, tmp_path, monkeypatch):
    from gamepilot.core.extensions import chessvision

    model = tmp_path / "models" / "chessboard.onnx"
    model.parent.mkdir()
    model.write_bytes(b"x")

    def no_board(frame, path, cancel=None):
        raise chessvision.BoardNotFoundError("画面里没有找到棋盘：请确认棋盘完整可见")

    monkeypatch.setattr(chessvision, "recognize", no_board)
    result = vision.chess({"deviceId": "dev"}, extension_dir=tmp_path)
    # 空棋盘 / 别的界面不是错误：照常给截图，没有网格、没有棋子。
    assert result["found"] is False and result["grid"] is None and result["pieces"] == 0
    assert result["board"] == ["........."] * 10
    assert result["width"] == 200 and result["imageBase64"]

    monkeypatch.setattr(
        chessvision,
        "recognize",
        lambda frame, path, cancel=None: {"board": ["........."] * 10, "camp": "red", "grid": {}, "pieces": 0},
    )
    assert vision.chess({"deviceId": "dev"}, extension_dir=tmp_path)["found"] is True


def test_gomoku_returns_the_frame_even_when_the_screen_has_no_board(vision):
    # 全黑画面：没有棋盘不是错误，照常给截图；没有网格、没有棋子。
    result = vision.gomoku({"deviceId": "dev"})
    assert result["found"] is False and result["grid"] is None and result["stones"] == 0
    assert result["board"] == ["." * 15] * 15
    assert result["width"] == 200 and result["height"] == 100 and result["imageBase64"] and result["frameId"]
    with pytest.raises(ValueError, match="parameters"):
        vision.gomoku({"deviceId": "dev", "path": "C:/secret"})
    with pytest.raises(ValueError, match="deviceId"):
        vision.gomoku({"deviceId": ""})


def test_gomoku_reads_a_real_board_from_the_device_frame(vision):
    scene = render_scene(11, stones=25)
    vision.sessions.sessions["dev"].last_frame = scene.frame
    result = vision.gomoku({"deviceId": "dev"})
    assert result["found"] is True and result["board"] == scene.board and result["stones"] == scene.stones
    assert set(result["grid"]) == {"x0", "y0", "dx", "dy"}
    assert result["width"] == scene.frame.shape[1] and result["frameId"]
    # 帧只被拷贝使用：识别后设备上的帧不变。
    assert vision.sessions.sessions["dev"].last_frame is scene.frame


def test_gomoku_is_cancellable_and_exclusive(vision):
    cancel = threading.Event()
    cancel.set()
    with pytest.raises(RuntimeError, match="cancelled"):
        vision.gomoku({"deviceId": "dev"}, cancel)
    assert vision._lock.acquire(blocking=False)
    try:
        with pytest.raises(RuntimeError, match="busy"):
            vision.gomoku({"deviceId": "dev"})
    finally:
        vision._lock.release()
    # 取消/忙碌之后锁已释放，可以再次识别。
    assert vision.gomoku({"deviceId": "dev"})["found"] is False


def test_gomoku_needs_vision_read_and_a_bound_device(tmp_path, vision):
    manager = Extensions(tmp_path / "installed", Models())
    manager.configure_vision(vision)
    manager.install(package(tmp_path, {"permissions": []}))
    with pytest.raises(PermissionError, match=r"vision\.read"):
        manager.vision("test-tool", "vision.gomoku", {"deviceId": "dev"})
    manager.install(package(tmp_path, {"permissions": ["vision.read"]}))
    assert manager.vision("test-tool", "vision.gomoku", {"deviceId": "dev"})["found"] is False
    # 与 vision.chess 同一套设备规则：设备必须是引擎里已有的会话。
    with pytest.raises(KeyError):
        manager.vision("test-tool", "vision.gomoku", {"deviceId": "dev2"})
    manager.shutdown()


def test_go_returns_the_frame_even_when_the_screen_has_no_board(vision):
    result = vision.go({"deviceId": "dev"})
    assert result["found"] is False and result["grid"] is None and result["stones"] == 0
    assert result["size"] == 19 and result["board"] == ["." * 19] * 19
    assert result["width"] == 200 and result["height"] == 100 and result["imageBase64"] and result["frameId"]
    with pytest.raises(ValueError, match="parameters"):
        vision.go({"deviceId": "dev", "path": "C:/secret"})
    with pytest.raises(ValueError, match="deviceId"):
        vision.go({"deviceId": ""})


@pytest.mark.parametrize("size", [19, 13, 9])
def test_go_reads_a_real_board_from_the_device_frame(vision, size):
    scene = render_scene(11, size=size, stones=20, dx=40.0)
    vision.sessions.sessions["dev"].last_frame = scene.frame
    result = vision.go({"deviceId": "dev"})
    assert result["found"] is True and result["size"] == size
    assert result["board"] == scene.board and result["stones"] == scene.stones
    assert set(result["grid"]) == {"x0", "y0", "dx", "dy"}
    assert result["width"] == scene.frame.shape[1] and result["frameId"]
    assert vision.sessions.sessions["dev"].last_frame is scene.frame


def test_go_is_cancellable_and_exclusive(vision):
    cancel = threading.Event()
    cancel.set()
    with pytest.raises(RuntimeError, match="cancelled"):
        vision.go({"deviceId": "dev"}, cancel)
    assert vision._lock.acquire(blocking=False)
    try:
        with pytest.raises(RuntimeError, match="busy"):
            vision.go({"deviceId": "dev"})
    finally:
        vision._lock.release()
    assert vision.go({"deviceId": "dev"})["found"] is False


def test_go_needs_vision_read_and_a_bound_device(tmp_path, vision):
    manager = Extensions(tmp_path / "installed", Models())
    manager.configure_vision(vision)
    manager.install(package(tmp_path, {"permissions": []}))
    with pytest.raises(PermissionError, match=r"vision\.read"):
        manager.vision("test-tool", "vision.go", {"deviceId": "dev"})
    manager.install(package(tmp_path, {"permissions": ["vision.read"]}))
    assert manager.vision("test-tool", "vision.go", {"deviceId": "dev"})["found"] is False
    with pytest.raises(KeyError):
        manager.vision("test-tool", "vision.go", {"deviceId": "dev2"})
    manager.shutdown()


def detect_payload(**kwargs):
    return {
        "deviceId": "dev",
        "modelId": "cards.pt",
        "confidence": 0.5,
        "regions": [{"id": "hand", "x": 0.5, "y": 0.2, "width": 0.5, "height": 0.5}],
        **kwargs,
    }


def test_detection_crop_global_bbox_and_same_frame(vision):
    result = vision.detect(detect_payload())
    assert result["frameId"] == vision.capture({"deviceId": "dev"})["frameId"]
    assert result["detections"] == [
        {"label": "A", "confidence": 0.9, "regionId": "hand", "box": {"x": 102, "y": 23, "width": 10, "height": 10}}
    ]
    model = next(iter(vision._pool.values()))
    assert model.crops == [(50, 100, 3)]
    vision.detect(detect_payload())
    assert len(vision._pool) == 1
    assert len(model.crops) == 2
    vision.shutdown()
    assert model.stopped


@pytest.mark.parametrize(
    "rois",
    [
        [],
        [{}],
        [{"id": "hand", "x": 0, "y": 0, "width": 1, "height": 1}] * 6,
        [{"id": "hand", "x": 0, "y": 0, "width": 1, "height": 1}] * 2,
        [{"id": "invalid", "x": 0, "y": 0, "width": 1, "height": 1}],
        [{"id": "hand", "x": -0.1, "y": 0, "width": 1, "height": 1}],
        [{"id": "hand", "x": 0.1, "y": 0, "width": 1, "height": 1}],
        [{"id": "hand", "x": 0, "y": 0, "width": 0, "height": 1}],
        [{"id": "hand", "x": float("nan"), "y": 0, "width": 1, "height": 1}],
    ],
)
def test_invalid_regions(vision, rois):
    with pytest.raises(ValueError):
        vision.detect(detect_payload(regions=rois))
    assert not vision._pool


@pytest.mark.parametrize("model", ["../cards.pt", "prompt.pt", "unknown.pt", "https://bad/cards.pt", "absent.pt"])
def test_model_allowlist(vision, model):
    with pytest.raises(ValueError, match="registered fixed"):
        vision.detect(detect_payload(modelId=model))


def test_image_caps_and_no_extra_paths(vision, monkeypatch):
    monkeypatch.setattr(newvision, "MAX_IMAGE_BYTES", 4)
    with pytest.raises(ValueError, match="4 MiB"):
        vision.capture({"deviceId": "dev"})
    with pytest.raises(ValueError, match="parameters"):
        vision.capture({"deviceId": "dev", "path": "C:/secret"})
    with pytest.raises(ValueError, match="parameters"):
        vision.detect(detect_payload(path="C:/secret"))


def test_permission_enabled_revocation_and_busy(tmp_path, vision):
    manager = Extensions(tmp_path / "installed", Models())
    manager.configure_vision(vision)
    manager.install(package(tmp_path, {"permissions": []}))
    with pytest.raises(PermissionError, match=r"vision\.read"):
        manager.vision("test-tool", "vision.models", {})
    manager.install(package(tmp_path, {"permissions": ["vision.read"]}))
    assert manager.vision("test-tool", "vision.models", {})["models"]
    with pytest.raises(ValueError, match="Unsupported"):
        manager.vision("test-tool", "device.click", {})
    started = threading.Event()

    class Blocking:
        def models(self):
            return {"models": []}

        def devices(self):
            return {"devices": []}

        def detect(self, payload, cancel):
            started.set()
            while not cancel.is_set():
                time.sleep(0.005)
            raise RuntimeError("cancelled")

        def shutdown(self):
            pass

    manager._vision = Blocking()
    with ThreadPoolExecutor() as pool:
        active = pool.submit(manager.vision, "test-tool", "vision.detect", {})
        assert started.wait(2)
        # Listings remain available while expensive detection holds its slot.
        models = pool.submit(manager.vision, "test-tool", "vision.models", {})
        devices = pool.submit(manager.vision, "test-tool", "vision.devices", {})
        assert models.result(timeout=2) == {"models": []}
        assert devices.result(timeout=2) == {"devices": []}
        with pytest.raises(RuntimeError, match="busy"):
            manager.vision("test-tool", "vision.capture", {})
        manager.set_enabled("test-tool", False)
        with pytest.raises(RuntimeError, match="cancelled"):
            active.result(timeout=2)
    with pytest.raises(PermissionError, match="disabled"):
        manager.vision("test-tool", "vision.models", {})
    manager.shutdown()
