"""运行时判定（`recognizer.live`）与按保存参数试跑（`recognizer.probe`）。

背景：AI 识别弹窗里的「实时画面」预览能命中，主界面投屏上的运行时识别却显示未命中。
两者共用同一个 worker/模型，但调用方式不同（同步预览 vs 异步+节流+投票+时效）。
这里钉住三件事：
1. `YoloRecognizer.detect` 必须把「为什么没命中」记成原因码，而不是一律当没命中；
2. 试跑必须用**已保存**的 spec（conf/imgsz/tile/classes/roi，IoU 固定 0.45）且返回像素框；
3. `recognizer.live` 只读判定状态，不触发推理。
"""

from __future__ import annotations

from typing import Any

import numpy as np
import pytest

from gamepilot.core.frame import Frame
from gamepilot.core.geometry import Rect
from gamepilot.core.recognizer import (
    YOLO_REASON_DISABLED,
    YOLO_REASON_HIT,
    YOLO_REASON_NO_HIT,
    YOLO_REASON_PREVIEW_HOLD,
    YOLO_REASON_STALE,
    YOLO_REASON_UNAVAILABLE,
    YoloRecognizer,
)
from gamepilot.core.yolo.yolo import YOLO_MANAGER
from gamepilot.devices.synthetic_test import SyntheticController
from gamepilot.project import Project
from gamepilot.session import DeviceSession


class FakeManager:
    """替身：返回预置结果，用来把识别器逻辑和真模型解耦。"""

    def __init__(self, dets: list[dict[str, Any]] | None = None, frame_index: int = 0) -> None:
        self.dets = dets or []
        self.result_frame = frame_index
        self.preview_holding = False
        self.calls: list[dict[str, Any]] = []

    def submit(self, image: np.ndarray, classes: list[str], examples: list[dict[str, Any]], **kwargs: object):
        self.calls.append({"classes": list(classes), "examples": examples, **kwargs})
        return self.dets, self.result_frame


class UnavailableManager:
    def submit(self, image: np.ndarray, classes: list[str], examples: list[dict[str, Any]], **kwargs: object):
        return None


class SyncManager:
    """`detect_sync` 走 `preview`（同步），不是 `submit`。"""

    device = "cpu"

    def __init__(self, dets: list[dict[str, Any]] | None = None) -> None:
        self.dets = dets or []
        self.kwargs: dict[str, Any] = {}
        self.examples: list[dict[str, Any]] = []

    def preview(self, image: np.ndarray, examples: list[dict[str, Any]], **kwargs: object):
        self.examples = examples
        self.kwargs = kwargs
        return self.dets, 1.5, 8.0


def make_frame(width: int = 100, height: int = 100, index: int = 0) -> Frame:
    return Frame(image=np.zeros((height, width, 3), dtype=np.uint8), size=(width, height), index=index)


def test_reason_hit_and_no_hit() -> None:
    hit = YoloRecognizer(
        label="m",
        classes=["monster"],
        manager=FakeManager([{"class": "monster", "conf": 0.9, "bbox": [0, 0, 10, 10]}]),
    )
    assert hit.detect(make_frame())
    assert hit.last_reason == YOLO_REASON_HIT
    assert hit.last_result_frame == 0

    miss = YoloRecognizer(label="m", classes=["monster"], manager=FakeManager([]))
    assert miss.detect(make_frame()) == []
    assert miss.last_reason == YOLO_REASON_NO_HIT


def test_reason_disabled_unavailable_stale_and_preview_hold() -> None:
    disabled = YoloRecognizer(label="m", classes=[], enabled=False, manager=FakeManager([]))
    assert disabled.detect(make_frame()) == []
    assert disabled.last_reason == YOLO_REASON_DISABLED

    unavailable = YoloRecognizer(label="m", classes=["monster"], manager=UnavailableManager())
    assert unavailable.detect(make_frame()) == []
    assert unavailable.last_reason == YOLO_REASON_UNAVAILABLE

    stale = YoloRecognizer(
        label="m",
        classes=["monster"],
        max_age_frames=4,
        manager=FakeManager([{"class": "monster", "conf": 0.9, "bbox": [0, 0, 10, 10]}], frame_index=5),
    )
    assert stale.detect(make_frame(index=10)) == []
    assert stale.last_reason == YOLO_REASON_STALE

    holding_manager = FakeManager([], frame_index=7)
    holding_manager.preview_holding = True
    holding = YoloRecognizer(label="m", classes=["monster"], manager=holding_manager)
    assert holding.detect(make_frame(index=7)) == []
    assert holding.last_reason == YOLO_REASON_PREVIEW_HOLD, "让路不能和真空结果混为一谈"


def test_detect_sync_uses_saved_spec_and_keeps_pixels() -> None:
    manager = SyncManager(
        [
            {"class": "a", "conf": 0.9, "bbox": [10, 20, 30, 40]},
            {"class": "b", "conf": 0.8, "bbox": [80, 80, 95, 95]},  # ROI 外
            {"class": "其他", "conf": 0.95, "bbox": [10, 10, 20, 20]},  # 类别不匹配
        ]
    )
    recognizer = YoloRecognizer(
        label="目标",
        classes=["a", "b"],
        threshold=0.25,
        imgsz=960,
        tile=True,
        tile_size=960,
        roi=Rect(0.0, 0.0, 0.5, 0.5),
        manager=manager,
    )

    dets, queue_ms, infer_ms = recognizer.detect_sync(np.zeros((100, 100, 3), dtype=np.uint8))

    assert [det["class"] for det in dets] == ["a"]
    assert dets[0]["bbox"] == [10.0, 20.0, 30.0, 40.0], "试跑返回像素框，不转归一化"
    assert manager.kwargs["conf"] == pytest.approx(0.25)
    assert manager.kwargs["imgsz"] == 960
    assert manager.kwargs["iou"] == pytest.approx(0.45), "运行时 IoU 固定 0.45"
    assert manager.kwargs["tile"] is True
    assert queue_ms == pytest.approx(1.5) and infer_ms == pytest.approx(8.0)


def test_detect_sync_rejects_empty_image() -> None:
    recognizer = YoloRecognizer(label="m", classes=["monster"], manager=SyncManager())
    with pytest.raises(RuntimeError, match="还没有可用画面"):
        recognizer.detect_sync(np.zeros((0, 0, 3), dtype=np.uint8))


@pytest.fixture()
def session(tmp_path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("GAMEPILOT_CONFIG_DIR", str(tmp_path / ".config"))
    monkeypatch.setenv("GAMEPILOT_WORKSPACE_DIR", str(tmp_path / ".workspaces"))
    monkeypatch.delenv("GAMEPILOT_PROJECT_DIR", raising=False)
    project = Project(root=str(tmp_path)).ensure()
    device = DeviceSession("synthetic:probe", SyntheticController(), project, lambda *_a, **_k: None)
    device.last_frame = np.zeros((100, 200, 3), dtype=np.uint8)
    device._latest_frame = Frame(image=np.zeros((100, 200, 3), dtype=np.uint8), size=(200, 100), index=7)
    device.add_recognizer(
        "monster",
        {"type": "yolo", "classes": ["a", "b"], "threshold": 0.25, "imgsz": 960, "roi": [0.0, 0.0, 1.0, 1.0]},
    )
    yield device
    device.stop()


def test_probe_uses_saved_spec(session, monkeypatch: pytest.MonkeyPatch) -> None:
    seen: dict[str, Any] = {}

    def fake_preview(image: np.ndarray, examples: list[dict[str, Any]], **kwargs: object):
        seen["shape"] = image.shape
        seen.update(kwargs)
        return (
            [
                {"class": "a", "conf": 0.9, "bbox": [10, 20, 30, 40]},
                {"class": "其他", "conf": 0.95, "bbox": [10, 10, 20, 20]},
            ],
            2.0,
            11.0,
        )

    monkeypatch.setattr(YOLO_MANAGER, "preview", fake_preview)

    result = session.probe_recognizer("monster")

    assert result["label"] == "monster"
    assert [det["class"] for det in result["dets"]] == ["a"], "按已保存类别过滤"
    assert result["dets"][0]["bbox"] == [10.0, 20.0, 30.0, 40.0]
    assert result["width"] == 200 and result["height"] == 100
    assert result["frameIndex"] == 7
    assert result["pausedRuntimeMs"] == 3000
    assert result["spec"]["threshold"] == pytest.approx(0.25)
    assert result["spec"]["imgsz"] == 960
    assert result["spec"]["classes"] == ["a", "b"]
    assert seen["conf"] == pytest.approx(0.25)
    assert seen["iou"] == pytest.approx(0.45)
    assert seen["imgsz"] == 960


def test_live_reports_reason_without_running_inference(session, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(
        YOLO_MANAGER,
        "preview",
        lambda *_a, **_k: (_ for _ in ()).throw(AssertionError("live 不能触发推理")),
    )

    live = session.recognizer_live("monster")
    assert live["exists"] is True and live["enabled"] is True
    assert live["state"] == "idle"
    assert live["reason"] == "idle"
    assert live["spec"]["classes"] == ["a", "b"]
    assert live["vote"] >= 1

    recognizer = session.engine.graph.recognizers["monster"]
    assert isinstance(recognizer, YoloRecognizer)
    recognizer.last_reason = YOLO_REASON_STALE
    recognizer.last_result_frame = 3
    refreshed = session.recognizer_live("monster")
    assert refreshed["reason"] == YOLO_REASON_STALE
    assert refreshed["resultFrame"] == 3
    assert refreshed["lagFrames"] == 4

    missing = session.recognizer_live("ghost")
    assert missing["exists"] is False
    assert missing["reason"] == "not_loaded"
    assert missing["spec"] is None
