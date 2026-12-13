"""Explicit preview targets and detect-only editing use the selected content, not live frames."""

import base64
import io
import json
from unittest.mock import Mock

import cv2
import numpy as np
import pytest

from gamepilot.core.yolo.yolo import YOLO_MANAGER
from gamepilot.devices.synthetic_test import SyntheticController
from gamepilot.project import Project
from gamepilot.rpc.stdio import RpcServer
from gamepilot.session import DeviceSession


def image_url(value, shape=(12, 18, 3)):
    image = np.full(shape, value, dtype=np.uint8)
    ok, encoded = cv2.imencode(".png", image)
    assert ok
    return "data:image/png;base64," + base64.b64encode(encoded).decode("ascii")


@pytest.fixture
def preview(tmp_path, monkeypatch):
    monkeypatch.setenv("GAMEPILOT_CONFIG_DIR", str(tmp_path / ".config"))
    monkeypatch.setenv("GAMEPILOT_WORKSPACE_DIR", str(tmp_path / ".workspaces"))
    output = io.StringIO()
    server = RpcServer(io.StringIO(), output)
    server.sessions.use_project(str(tmp_path))
    session = DeviceSession(
        "synthetic:target", SyntheticController(), Project(root=str(tmp_path)).ensure(), server.notify
    )
    session.last_frame = np.zeros((16, 24, 3), dtype=np.uint8)
    server.sessions.sessions[session.device_id] = session
    infer = Mock(
        return_value=(
            [
                {"class": "horse", "conf": 0.9, "bbox": [1, 2, 3, 4]},
                {"class": "enemy", "conf": 0.8, "bbox": [4, 5, 6, 7]},
            ],
            1.0,
            2.0,
        )
    )
    monkeypatch.setattr(YOLO_MANAGER, "preview", infer)

    def call(method="recognizer.preview", **params):
        output.seek(0)
        output.truncate(0)
        server.handle_line(
            json.dumps(
                {"jsonrpc": "2.0", "id": 1, "method": method, "params": {"deviceId": session.device_id, **params}}
            )
        )
        return next(json.loads(line) for line in output.getvalue().splitlines() if json.loads(line).get("id") == 1)

    yield session, infer, call
    server.sessions.stop_all()


def test_explicit_target_echo_and_no_live_frame_required(preview):
    session, infer, call = preview
    session.last_frame = None
    reply = call(examples=[], classes=["horse"], targetImage=image_url(93), targetId="take-1:4")
    result = reply["result"]
    assert result["targetId"] == "take-1:4"
    assert (result["width"], result["height"]) == (18, 12)
    assert [det["class"] for det in result["dets"]] == ["horse"]
    assert np.all(infer.call_args.args[0] == 93)
    assert infer.call_args.args[1] == []


@pytest.mark.parametrize(
    "bad",
    [None, "", "garbage", "data:image/png;base64,@@@@", "data:image/png;base64,YWJj", "data:text/plain;base64,YWJj"],
)
def test_invalid_explicit_image_never_falls_back(preview, bad):
    _, infer, call = preview
    reply = call(examples=[], classes=["horse"], targetImage=bad, targetId="bad")
    assert "error" in reply
    infer.assert_not_called()


def test_changing_explicit_frame_and_reference_content_invalidates_path(preview):
    _, infer, call = preview
    options = {"previewId": "same", "examples": [{"rect": [0.1, 0.1, 0.3, 0.3], "label": "horse"}], "freeze": True}
    call(**options, targetImage=image_url(20), targetId="first")
    first = infer.call_args.args[1][0]["path"]
    call(**options, targetImage=image_url(40), targetId="second")
    second = infer.call_args.args[1][0]["path"]
    assert first != second
    assert np.all(infer.call_args.args[0] == 40)
    options["examples"][0]["image"] = image_url(60)
    call(**options, targetImage=image_url(40), targetId="third")
    assert infer.call_args.args[1][0]["path"] != second
    assert np.all(cv2.imread(infer.call_args.args[1][0]["path"]) == 60)


def test_detect_update_empty_examples_preserves_classes(preview):
    session, _, call = preview
    session.add_recognizer("horse", {"type": "yolo", "classes": ["horse"], "examples": [], "threshold": 0.3})
    reply = call("recognizer.update", label="horse", spec={"examples": [], "threshold": 0.6})
    assert "result" in reply
    spec = reply["result"]["graph"]["recognizers"]["horse"]
    assert spec["classes"] == ["horse"]
    assert spec["examples"] == []
    detail = session.recognizer_detail("horse")
    assert detail["classes"] == ["horse"]
    assert detail["threshold"] == 0.6
    reply = call("recognizer.update", label="horse", spec={"examples": [], "classes": ["enemy"]})
    assert reply["result"]["graph"]["recognizers"]["horse"]["classes"] == ["enemy"]
    cleared = call("recognizer.update", label="horse", spec={"examples": [], "classes": []})
    assert cleared["result"]["graph"]["recognizers"]["horse"]["enabled"] is False


def test_text_only_preview_forwards_reference_description_and_filters_alias(preview):
    _, infer, call = preview
    reply = call(examples=[], textPrompts=[{"label": "horse", "text": "a horse rider"}], targetImage=image_url(42))
    assert [det["class"] for det in reply["result"]["dets"]] == ["horse"]
    assert infer.call_args.args[1] == [{"path": "text-prompt://a horse rider", "rect": [], "label": "horse"}]


def test_preview_without_device_session_uses_explicit_target(tmp_path, monkeypatch):
    """模型标注：设备没连时也能对已录好的帧跑 YOLOE，但实时预览仍要求设备在线。"""
    monkeypatch.setenv("GAMEPILOT_CONFIG_DIR", str(tmp_path / ".config"))
    monkeypatch.setenv("GAMEPILOT_WORKSPACE_DIR", str(tmp_path / ".workspaces"))
    output = io.StringIO()
    server = RpcServer(io.StringIO(), output)
    server.sessions.use_project(str(tmp_path))
    infer = Mock(return_value=([{"class": "horse", "conf": 0.9, "bbox": [1, 2, 3, 4]}], 1.0, 2.0))
    monkeypatch.setattr(YOLO_MANAGER, "preview", infer)

    def call(**params):
        output.seek(0)
        output.truncate(0)
        server.handle_line(
            json.dumps(
                {
                    "jsonrpc": "2.0",
                    "id": 1,
                    "method": "recognizer.preview",
                    "params": {"deviceId": "android:127.0.0.1:16384", **params},
                }
            )
        )
        return next(json.loads(line) for line in output.getvalue().splitlines() if json.loads(line).get("id") == 1)

    reply = call(
        examples=[{"rect": [0.1, 0.1, 0.3, 0.3], "label": "horse"}],
        classes=["horse"],
        targetImage=image_url(93),
        targetId="take:4",
    )
    assert reply["result"]["targetId"] == "take:4"
    assert (reply["result"]["width"], reply["result"]["height"]) == (18, 12)
    assert [det["class"] for det in reply["result"]["dets"]] == ["horse"]

    missing = call(examples=[], classes=["horse"])
    assert "设备未连接" in json.dumps(missing, ensure_ascii=False)
    assert infer.call_count == 1

    server.sessions.stop_all()
