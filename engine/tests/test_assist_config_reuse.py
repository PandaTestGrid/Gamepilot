"""assist.annotate 的 worker 配置往返次数：同一示例不应每次都触发 configure。

回归：前端在示例图「带/不带 image」之间切换时，引擎落盘路径会变，
worker 的配置缓存 key 随之失效，每次都要重新 configure（重建视觉向量，数秒）。
"""

from __future__ import annotations

import base64

import cv2
import numpy as np

from gamepilot.core.yolo import yolo
from gamepilot.sessions import assist_annotate


def _url(value: int) -> str:
    image = np.full((8, 8, 3), value, dtype=np.uint8)
    ok, buffer = cv2.imencode(".png", image)
    assert ok
    return "data:image/png;base64," + base64.b64encode(buffer.tobytes()).decode("ascii")


def _count_config_roundtrips(monkeypatch) -> list[int]:
    writes: list[int] = []
    monkeypatch.setattr(yolo, "_ipc_write", lambda _stream, msg: writes.append(1) if msg.get("type") == "config" else None)
    monkeypatch.setattr(yolo, "_read", lambda _stream, _timeout: {"type": "config_ok"})
    return writes


def test_same_example_does_not_reconfigure_when_image_omitted(monkeypatch, tmp_path) -> None:
    writes = _count_config_roundtrips(monkeypatch)
    monkeypatch.setattr(assist_annotate, "_reference_dir", lambda _model: str(tmp_path))
    manager = yolo.YoloManager.__new__(yolo.YoloManager)
    manager.__init__()  # type: ignore[misc]
    manager._proc = type("P", (), {"stdin": object(), "stdout": object()})()  # type: ignore[assignment]
    rect = [0.2, 0.2, 0.4, 0.4]
    first = assist_annotate._prepare_examples([{"rect": rect, "label": "enemy", "image": _url(7)}], "m.pt", str(tmp_path))
    manager._ensure_config(("enemy",), first)
    again = assist_annotate._prepare_examples([{"rect": rect, "label": "enemy"}], "m.pt", str(tmp_path))
    manager._ensure_config(("enemy",), again)
    assert len(writes) == 1, f"同一示例重复 configure {len(writes)} 次"
