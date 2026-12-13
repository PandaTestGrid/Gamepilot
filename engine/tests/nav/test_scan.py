"""采集线程 `ScanSession` 与 `nav.scan.*` / `nav.capture` RPC。"""

from __future__ import annotations

import re
import time
from types import SimpleNamespace
from typing import Any

import numpy as np
import pytest

from gamepilot.nav import scan
from gamepilot.protocol import (
    METHOD_NAV_CAPTURE,
    METHOD_NAV_MAP_LIST,
    METHOD_NAV_SCAN_CANCEL,
    METHOD_NAV_SCAN_START,
    METHOD_NAV_SCAN_STATUS,
    METHOD_NAV_SCAN_STOP,
)
from gamepilot.rpc import nav

MINIMAP = 240
STATUS_KEYS = {
    "scanId",
    "active",
    "paused",
    "state",
    "unchanged",
    "unaligned",
    "skipped",
    "frames",
    "placed",
    "width",
    "height",
    "preview",
    "previewWidth",
    "previewHeight",
    "originX",
    "originY",
    "frameRect",
    "elapsedMs",
    "error",
    "sourceState",
    "sourceError",
    "sourceFrameIndex",
    "frameAgeMs",
    "lastOutcome",
    "processingMs",
    "registrationMs",
    "publicationMs",
}


def world_texture(width: int = 1200, height: int = 900, seed: int = 5) -> np.ndarray:
    rng = np.random.default_rng(seed)
    return rng.integers(1, 256, size=(height, width, 3), dtype=np.uint8)


def minimap_crop(world: np.ndarray, x: int, y: int) -> np.ndarray:
    return world[y : y + MINIMAP, x : x + MINIMAP].copy()


def wait_until(predicate: Any, timeout: float = 3.0) -> bool:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return True
        time.sleep(0.02)
    return False

# --------------------------------------------------------------------------- #
# ScanSession（后台线程）
# --------------------------------------------------------------------------- #


class FakeDeviceSession:
    """最小设备会话：`_latest_frame` / `last_frame` / `index` 三项就够扫描用。"""

    def __init__(self) -> None:
        self._latest_frame: SimpleNamespace | None = None
        self.last_frame: np.ndarray | None = None
        self.index = 0

    def push(self, image: np.ndarray) -> None:
        self.index += 1
        self.last_frame = image
        self._latest_frame = SimpleNamespace(image=image, index=self.index)


def test_scan_session_collects_frames_and_stops() -> None:
    world = world_texture()
    source = FakeDeviceSession()
    session = scan.ScanSession(source, (0.0, 0.0, 1.0, 1.0), device_id="dev")
    session.start()
    try:
        for index, (x, y) in enumerate([(0, 0), (60, 0), (120, 0), (120, 60)], start=1):
            source.push(minimap_crop(world, x, y))
            assert wait_until(lambda expected=index: session.snapshot()["frames"] >= expected), (
                f"frame {index} not consumed"
            )
        snapshot = session.snapshot()
        assert snapshot["active"] is True
        assert snapshot["frames"] == 4
        assert snapshot["placed"] == 4
        assert snapshot["error"] is None
        assert snapshot["preview"] is not None
        assert snapshot["preview"].startswith("data:image/png;base64,")
        assert (snapshot["width"], snapshot["height"]) == (360, 300)
        image = session.stop()
    finally:
        session.cancel()
    assert image is not None
    assert image.shape == (300, 360, 3)
    assert session.is_active is False


def test_scan_session_cancel_discards() -> None:
    source = FakeDeviceSession()
    session = scan.ScanSession(source, (0.0, 0.0, 1.0, 1.0))
    session.start()
    source.push(minimap_crop(world_texture(), 0, 0))
    assert wait_until(lambda: session.snapshot()["frames"] >= 1)
    session.cancel()
    assert session.is_active is False


# --------------------------------------------------------------------------- #
# RPC handle 层（假 server + stub manager）
# --------------------------------------------------------------------------- #


class FakeServer:
    def __init__(self) -> None:
        self.methods: dict[str, Any] = {}

    def method(self, name: str) -> Any:
        def register(handler: Any) -> Any:
            self.methods[name] = handler
            return handler

        return register


class FakeManager:
    def __init__(self) -> None:
        self.sessions: dict[str, FakeDeviceSession] = {}

    def get(self, device_id: str) -> FakeDeviceSession:
        if device_id not in self.sessions:
            raise ValueError(f"设备未连接: {device_id}")
        return self.sessions[device_id]


@pytest.fixture(autouse=True)
def clean_scans() -> Any:
    """测试结束后兜底清掉模块级扫描表，避免一个用例失败污染后面的用例。"""
    yield
    with nav._SCANS_LOCK:  # 测试兜底：模块级扫描表不留残留
        leftovers = list(nav._SCANS.values())
        nav._SCANS.clear()
    for item in leftovers:
        item.cancel()


@pytest.fixture
def rpc(monkeypatch: pytest.MonkeyPatch, tmp_path: Any) -> tuple[dict[str, Any], FakeManager]:
    monkeypatch.setenv("GAMEPILOT_CONFIG_DIR", str(tmp_path))
    manager = FakeManager()
    server = FakeServer()
    nav.register(server, manager)  # type: ignore[arg-type]
    return server.methods, manager


def test_scan_start_validates_roi_and_device(rpc: tuple[dict[str, Any], FakeManager]) -> None:
    methods, manager = rpc
    with pytest.raises(ValueError, match="小地图选区太小"):
        methods[METHOD_NAV_SCAN_START]({"deviceId": "dev", "roi": [0.1, 0.1, 0.01, 0.5]})
    with pytest.raises(ValueError, match="小地图选区无效"):
        methods[METHOD_NAV_SCAN_START]({"deviceId": "dev", "roi": [0.9, 0.1, 0.2, 0.2]})
    with pytest.raises(ValueError, match="设备未连接"):
        methods[METHOD_NAV_SCAN_START]({"deviceId": "missing", "roi": [0.0, 0.0, 0.5, 0.5]})
    assert manager.sessions == {}


def test_scan_start_status_cancel(rpc: tuple[dict[str, Any], FakeManager]) -> None:
    methods, manager = rpc
    manager.sessions["dev"] = FakeDeviceSession()
    scan_id = methods[METHOD_NAV_SCAN_START]({"deviceId": "dev", "roi": [0.0, 0.0, 0.5, 0.5]})["scanId"]
    assert re.fullmatch(r"[0-9a-f]{32}", scan_id)

    status = methods[METHOD_NAV_SCAN_STATUS]({"scanId": scan_id})
    assert set(status) == STATUS_KEYS
    assert status["scanId"] == scan_id
    assert status["active"] is True
    assert status["preview"] is None
    assert (status["width"], status["height"]) == (0, 0)
    assert status["error"] is None
    assert status["elapsedMs"] >= 0

    recovered = methods[METHOD_NAV_SCAN_START]({"deviceId": "dev", "roi": [0.0, 0.0, 0.5, 0.5]})
    assert recovered["scanId"] == scan_id
    assert recovered["resumed"] is True

    assert methods[METHOD_NAV_SCAN_CANCEL]({"scanId": scan_id}) == {"ok": True}
    with pytest.raises(ValueError, match="扫描不存在或已结束"):
        methods[METHOD_NAV_SCAN_STATUS]({"scanId": scan_id})
    assert methods[METHOD_NAV_MAP_LIST]({})["maps"] == []


def test_scan_unknown_id_errors(rpc: tuple[dict[str, Any], FakeManager]) -> None:
    methods, _ = rpc
    for method in (METHOD_NAV_SCAN_STATUS, METHOD_NAV_SCAN_CANCEL):
        with pytest.raises(ValueError, match="扫描不存在或已结束"):
            methods[method]({"scanId": "f" * 32})
    with pytest.raises(ValueError, match="扫描不存在或已结束"):
        methods[METHOD_NAV_SCAN_STOP]({"scanId": "f" * 32, "name": "地图"})


def test_scan_stop_creates_map_without_localization_roi(rpc: tuple[dict[str, Any], FakeManager]) -> None:
    methods, manager = rpc
    source = FakeDeviceSession()
    manager.sessions["dev"] = source
    source.push(minimap_crop(world_texture(), 0, 0))

    roi = [0.0, 0.0, 1.0, 1.0]
    scan_id = methods[METHOD_NAV_SCAN_START]({"deviceId": "dev", "roi": roi})["scanId"]
    assert wait_until(lambda: methods[METHOD_NAV_SCAN_STATUS]({"scanId": scan_id})["frames"] >= 1)

    result = methods[METHOD_NAV_SCAN_STOP]({"scanId": scan_id, "name": "采集地图"})
    assert (result["map"]["width"], result["map"]["height"]) == (MINIMAP, MINIMAP)
    assert result["map"]["minimapRoi"] is None
    assert result["preview"].startswith("data:image/png;base64,")
    assert (result["previewWidth"], result["previewHeight"]) == (MINIMAP, MINIMAP)
    listed = methods[METHOD_NAV_MAP_LIST]({})
    assert [item["id"] for item in listed["maps"]] == [result["map"]["id"]]
    with pytest.raises(ValueError, match="扫描不存在或已结束"):
        methods[METHOD_NAV_SCAN_STATUS]({"scanId": scan_id})


@pytest.mark.parametrize("profile", ["manual", "world-map"])
@pytest.mark.parametrize("existing_roi", [None, [0.7, 0.02, 0.25, 0.3]])
def test_scan_capture_roi_never_changes_localization_roi(
    rpc: tuple[dict[str, Any], FakeManager], monkeypatch: pytest.MonkeyPatch,
    profile: str, existing_roi: list[float] | None,
) -> None:
    methods, manager = rpc
    source = FakeDeviceSession()
    manager.sessions["dev"] = source
    source.push(world_texture(400, 300))
    request = {"deviceId": "dev", "profile": profile}
    if profile == "manual":
        request["roi"] = [0.1, 0.1, 0.6, 0.6]
    scan_id = methods[METHOD_NAV_SCAN_START](request)["scanId"]
    assert wait_until(lambda: methods[METHOD_NAV_SCAN_STATUS]({"scanId": scan_id})["frames"] >= 1)
    # A metadata retry may already have a map with separately configured positioning.
    if existing_roi is not None:
        saved = nav.store.create_from_image("retry", source.last_frame)
        nav.store.save_patch(saved.id, {"minimapRoi": existing_roi})
        nav._get_scan(scan_id).saved_map_id = saved.id
    patches = []
    original = nav.store.save_patch
    def record_patch(map_id: str, patch: dict[str, Any]) -> Any:
        patches.append(patch.copy())
        return original(map_id, patch)
    monkeypatch.setattr(nav.store, "save_patch", record_patch)
    result = methods[METHOD_NAV_SCAN_STOP]({"scanId": scan_id, "name": "采集地图"})
    assert patches == [{"name": "采集地图"}]
    assert result["map"]["minimapRoi"] == existing_roi
    loaded, _image = nav.store.load_map(result["map"]["id"])
    assert loaded.minimap_roi == existing_roi


def test_scan_stop_without_frames_errors(rpc: tuple[dict[str, Any], FakeManager]) -> None:
    methods, manager = rpc
    manager.sessions["dev"] = FakeDeviceSession()
    scan_id = methods[METHOD_NAV_SCAN_START]({"deviceId": "dev", "roi": [0.0, 0.0, 0.5, 0.5]})["scanId"]
    with pytest.raises(ValueError, match="没有采到有效地图"):
        methods[METHOD_NAV_SCAN_STOP]({"scanId": scan_id, "name": "空地图"})


def test_capture_with_roi_crops_frame(rpc: tuple[dict[str, Any], FakeManager]) -> None:
    methods, manager = rpc
    source = FakeDeviceSession()
    source.last_frame = world_texture(200, 100)
    manager.sessions["cap"] = source

    result = methods[METHOD_NAV_CAPTURE]({"deviceId": "cap", "roi": [0.1, 0.2, 0.5, 0.4]})
    assert (result["width"], result["height"]) == (100, 40)
    assert result["image"].startswith("data:image/png;base64,")

    with pytest.raises(ValueError, match="小地图选区无效"):
        methods[METHOD_NAV_CAPTURE]({"deviceId": "cap", "roi": [0.9, 0.0, 0.5, 0.5]})
