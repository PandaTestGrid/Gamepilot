"""Install the real Download Watch package and sample a synthetic device frame."""

from __future__ import annotations

import base64
import json
import zipfile
from io import BytesIO
from pathlib import Path

import cv2
import numpy as np
import pytest

from gamepilot.core.extensions.manager import Extensions
from gamepilot.rpc.stdio import RpcServer

PACKAGE = Path(__file__).resolve().parents[3] / "extensions" / "download_watch"
IDENT = "personal.download_watch"


class TestVision:
    __test__ = False

    def __init__(self) -> None:
        self.percent = 40
        self.with_fill = True
        self.device_ids: list[str] = []

    def capture(self, params):
        self.device_ids.append(params["deviceId"])
        image = np.full((360, 640), 18, dtype=np.uint8)
        image[321:327, 120:520] = 56
        if self.with_fill:
            image[321:327, 120 : 120 + 4 * self.percent] = 170
        ok, encoded = cv2.imencode(".jpg", image)
        assert ok
        return {"frameId": str(len(self.device_ids)), "imageBase64": base64.b64encode(encoded).decode("ascii")}


def test_download_watch_panel_installs_and_samples_only_requested_device(tmp_path: Path) -> None:
    source = tmp_path / "download-watch.zip"
    manifest_path = PACKAGE / "extension.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    with zipfile.ZipFile(source, "w") as archive:
        archive.write(manifest_path, "extension.json")
        for entry in manifest["checksums"]:
            archive.write(PACKAGE / entry, entry)
    manager = Extensions(tmp_path / "extensions")
    vision = TestVision()
    manager.bind(RpcServer(BytesIO(), BytesIO()), sessions={}, vision=vision)
    try:
        manager.install(source)
        [entry] = manager.list()["extensions"]
        assert entry["id"] == IDENT and entry["commands"] == []
        assert entry["views"][0]["id"] == "main"
        payload = manager.view(IDENT, "main")
        assert payload["kind"] == "web" and "开始监视" in payload["html"]
        assert not vision.device_ids

        request = {"method": "sample", "params": {"deviceId": "android:test"}}
        assert manager.invoke(IDENT, "invoke", request) == {"frameId": "1", "percent": pytest.approx(40, abs=1)}
        vision.percent = 76
        assert manager.invoke(IDENT, "invoke", request) == {"frameId": "2", "percent": pytest.approx(76, abs=1)}
        vision.with_fill = False
        assert manager.invoke(IDENT, "invoke", request) == {"frameId": "3", "percent": None}
        assert vision.device_ids == ["android:test"] * 3
    finally:
        manager.shutdown()
