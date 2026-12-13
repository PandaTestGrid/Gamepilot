"""导航 RPC handler：假 server 收集 `@server.method`，逐方法验证 JSON 形状。"""

from __future__ import annotations

import base64
from types import SimpleNamespace
from typing import Any

import cv2
import numpy as np
import pytest

from gamepilot.core.image_codec import decode_frame_data_url, write_image_file
from gamepilot.nav.model import Processing
from gamepilot.protocol import (
    METHOD_NAV_CAPTURE,
    METHOD_NAV_FACING,
    METHOD_NAV_FACING_SAMPLE,
    METHOD_NAV_MAP_CREATE,
    METHOD_NAV_MAP_DELETE,
    METHOD_NAV_MAP_IMPORT,
    METHOD_NAV_MAP_LIST,
    METHOD_NAV_MAP_LOAD,
    METHOD_NAV_MAP_PIXEL,
    METHOD_NAV_MAP_PRESET,
    METHOD_NAV_MAP_PREVIEW,
    METHOD_NAV_MAP_SAVE,
    METHOD_NAV_POSE,
    METHOD_NAV_ROUTE_PLAN,
    METHOD_NAV_SCAN_CANCEL,
    METHOD_NAV_SCAN_PAUSE,
    METHOD_NAV_SCAN_START,
    METHOD_NAV_SCAN_STATUS,
    METHOD_NAV_SCAN_STOP,
    METHOD_NAV_STITCH,
)
from gamepilot.rpc import nav

MAP_KEYS = {
    "projectId",
    "id",
    "name",
    "width",
    "height",
    "createdAt",
    "updatedAt",
    "processing",
    "waypoints",
    "minimapRoi",
    "facing",
}


class FakeServer:
    """只收集方法，不启动真实 RPC 服务。"""

    def __init__(self) -> None:
        self.methods: dict[str, Any] = {}

    def method(self, name: str) -> Any:
        def register(handler: Any) -> Any:
            self.methods[name] = handler
            return handler

        return register


class FakeManager:
    """SessionManager 的 stub：`.get(deviceId).last_frame` 是当前帧。"""

    def __init__(self, frame: np.ndarray | None = None) -> None:
        self.frame = frame
        self.requested: list[str] = []

    def get(self, device_id: str) -> SimpleNamespace:
        self.requested.append(device_id)
        return SimpleNamespace(last_frame=self.frame)


@pytest.fixture
def rpc(monkeypatch: pytest.MonkeyPatch, tmp_path: Any) -> tuple[dict[str, Any], FakeManager]:
    monkeypatch.setenv("GAMEPILOT_CONFIG_DIR", str(tmp_path))
    manager = FakeManager()
    server = FakeServer()
    nav.register(server, manager)  # type: ignore[arg-type]
    return server.methods, manager


def texture(width: int = 120, height: int = 80, seed: int = 7) -> np.ndarray:
    rng = np.random.default_rng(seed)
    return rng.integers(0, 256, size=(height, width, 3), dtype=np.uint8)


def data_url(image: np.ndarray) -> str:
    ok, buffer = cv2.imencode(".png", image)
    assert ok
    return "data:image/png;base64," + base64.b64encode(buffer.tobytes()).decode("ascii")


def crop(image: np.ndarray, x: int, y: int, width: int, height: int) -> np.ndarray:
    return image[y : y + height, x : x + width].copy()


def test_registers_all_nav_methods(rpc: tuple[dict[str, Any], FakeManager]) -> None:
    methods, _ = rpc
    assert set(methods) == {
        "nav.image.render", "nav.image.export", "nav.image.ocr",
        "nav.image.ocr.status", "nav.image.ocr.cancel",
        "nav.project.list", "nav.project.create",
        "nav.walkability.load", "nav.walkability.preview", "nav.walkability.apply", "nav.walkability.save", "nav.walkability.region", "nav.walkability.analyze",
        METHOD_NAV_MAP_LIST,
        METHOD_NAV_MAP_CREATE,
        METHOD_NAV_MAP_IMPORT,
        METHOD_NAV_MAP_LOAD,
        METHOD_NAV_MAP_SAVE,
        METHOD_NAV_MAP_DELETE,
        METHOD_NAV_MAP_PREVIEW,
        METHOD_NAV_MAP_PIXEL,
        METHOD_NAV_MAP_PRESET,
        METHOD_NAV_CAPTURE,
        METHOD_NAV_FACING,
        METHOD_NAV_FACING_SAMPLE,
        METHOD_NAV_STITCH,
        METHOD_NAV_SCAN_START,
        METHOD_NAV_SCAN_STATUS,
        METHOD_NAV_SCAN_STOP,
        METHOD_NAV_SCAN_CANCEL,
        METHOD_NAV_SCAN_PAUSE,
        METHOD_NAV_ROUTE_PLAN,
        METHOD_NAV_POSE,
        "nav.perception.load",
        "nav.perception.save",
        "nav.perception.observe",
        "nav.follow.start",
        "nav.follow.probe",
        "nav.follow.status",
        "nav.follow.pause",
        "nav.follow.stop",
        "nav.target.start",
        "nav.target.status",
        "nav.target.configure",
        "nav.target.stop",
        "nav.alignment.start",
        "nav.alignment.status",
        "nav.alignment.stop",
    }


def test_map_lifecycle(rpc: tuple[dict[str, Any], FakeManager]) -> None:
    methods, _ = rpc
    created = methods[METHOD_NAV_MAP_CREATE]({"name": "主城", "image": data_url(texture())})
    map_data = created["map"]
    assert set(map_data) == MAP_KEYS
    assert map_data["name"] == "主城"
    assert (map_data["width"], map_data["height"]) == (120, 80)
    assert map_data["processing"] == {
        "grayscale": False,
        "threshold": 0,
        "invert": False,
        "denoise": False,
        "bwRed": 0,
        "bwYellow": 0,
        "bwGreen": 0,
        "bwCyan": 0,
        "bwBlue": 0,
        "bwMagenta": 0,
        "levelBlack": 0,
        "levelWhite": 255,
        "levelGamma": 1.0,
        "levelOutBlack": 0,
        "levelOutWhite": 255,
    }

    listed = methods[METHOD_NAV_MAP_LIST]({})
    assert listed["maps"][0]["id"] == map_data["id"]
    assert listed["maps"][0]["waypointCount"] == 0

    loaded = methods[METHOD_NAV_MAP_LOAD]({"id": map_data["id"]})
    assert set(loaded) == {"map", "preview", "previewWidth", "previewHeight"}
    assert loaded["preview"].startswith("data:image/png;base64,")
    assert (loaded["previewWidth"], loaded["previewHeight"]) == (120, 80)

    saved = methods[METHOD_NAV_MAP_SAVE](
        {
            "id": map_data["id"],
            "patch": {
                "name": "改名",
                "processing": {"threshold": 100, "invert": True},
                "waypoints": [{"id": "a", "name": "点位", "x": 3, "y": 4}],
            },
        }
    )
    assert saved["map"]["name"] == "改名"
    assert saved["map"]["processing"]["threshold"] == 100
    assert saved["map"]["processing"]["invert"] is True
    assert saved["map"]["waypoints"] == [{"id": "a", "name": "点位", "x": 3, "y": 4}]

    preview = methods[METHOD_NAV_MAP_PREVIEW]({"id": map_data["id"], "processing": {"grayscale": True, "invert": True}})
    assert set(preview) == {"preview", "previewWidth", "previewHeight"}
    assert preview["preview"].startswith("data:image/png;base64,")

    assert methods[METHOD_NAV_MAP_DELETE]({"id": map_data["id"]}) == {"ok": True}
    assert methods[METHOD_NAV_MAP_LIST]({}) == {"maps": []}


def test_create_rejects_bad_image_and_missing_name(rpc: tuple[dict[str, Any], FakeManager]) -> None:
    methods, _ = rpc
    with pytest.raises(ValueError, match="图片解码失败"):
        methods[METHOD_NAV_MAP_CREATE]({"name": "坏", "image": "data:image/png;base64,!!!"})
    with pytest.raises(ValueError, match="缺少参数 name"):
        methods[METHOD_NAV_MAP_CREATE]({"image": data_url(texture())})


def test_import_reads_local_path(rpc: tuple[dict[str, Any], FakeManager], tmp_path: Any) -> None:
    methods, _ = rpc
    source = tmp_path / "中文目录" / "地图.png"
    source.parent.mkdir()
    write_image_file(source, texture(40, 30))

    imported = methods[METHOD_NAV_MAP_IMPORT]({"name": "导入", "path": str(source)})
    assert (imported["map"]["width"], imported["map"]["height"]) == (40, 30)

    with pytest.raises(ValueError, match="读不到图片"):
        methods[METHOD_NAV_MAP_IMPORT]({"name": "缺", "path": str(tmp_path / "没有.png")})


def test_capture_returns_png_data_url(rpc: tuple[dict[str, Any], FakeManager]) -> None:
    methods, manager = rpc
    manager.frame = texture(80, 60)
    result = methods[METHOD_NAV_CAPTURE]({"deviceId": "device-1"})
    assert manager.requested == ["device-1"]
    assert (result["width"], result["height"]) == (80, 60)
    assert result["image"].startswith("data:image/png;base64,")
    raw = base64.b64decode(result["image"].partition(",")[2])
    decoded = cv2.imdecode(np.frombuffer(raw, dtype=np.uint8), cv2.IMREAD_COLOR)
    assert decoded is not None
    assert decoded.shape == (60, 80, 3)


def test_capture_without_frame_reports(rpc: tuple[dict[str, Any], FakeManager]) -> None:
    methods, manager = rpc
    manager.frame = None
    with pytest.raises(ValueError, match="设备还没有画面"):
        methods[METHOD_NAV_CAPTURE]({"deviceId": "device-1"})


def test_stitch_creates_map(rpc: tuple[dict[str, Any], FakeManager]) -> None:
    methods, _ = rpc
    source = texture(640, 480, seed=3)
    images = [data_url(crop(source, 0, 0, 512, 384)), data_url(crop(source, 128, 96, 512, 384))]
    result = methods[METHOD_NAV_STITCH]({"name": "拼接图", "images": images})
    assert (result["map"]["width"], result["map"]["height"]) == (640, 480)
    assert result["preview"].startswith("data:image/png;base64,")
    assert (result["previewWidth"], result["previewHeight"]) == (640, 480)
    listed = methods[METHOD_NAV_MAP_LIST]({})
    assert [item["id"] for item in listed["maps"]] == [result["map"]["id"]]


def test_stitch_requires_images(rpc: tuple[dict[str, Any], FakeManager]) -> None:
    methods, _ = rpc
    with pytest.raises(ValueError, match="缺少 images 参数"):
        methods[METHOD_NAV_STITCH]({"name": "空", "images": []})
    with pytest.raises(ValueError, match="至少需要 2 张"):
        methods[METHOD_NAV_STITCH]({"name": "一张", "images": [data_url(texture(64, 64))]})


def test_pose_locates_minimap_image_on_map(rpc: tuple[dict[str, Any], FakeManager]) -> None:
    methods, _ = rpc
    world = texture(200, 160, seed=3)
    created = methods[METHOD_NAV_MAP_CREATE]({"name": "定位图", "image": data_url(world)})
    map_id = created["map"]["id"]
    patch = crop(world, 60, 40, 60, 60)
    result = methods[METHOD_NAV_POSE]({"id": map_id, "image": data_url(patch)})
    assert result["found"] is True
    assert result["mapId"] == map_id
    assert abs(result["x"] - 90) <= 1.5
    assert abs(result["y"] - 70) <= 1.5


def test_pose_reports_not_found_without_guessing(rpc: tuple[dict[str, Any], FakeManager]) -> None:
    methods, _ = rpc
    created = methods[METHOD_NAV_MAP_CREATE]({"name": "无关图", "image": data_url(texture(200, 160, seed=3))})
    unrelated = texture(60, 60, seed=77)
    result = methods[METHOD_NAV_POSE]({"id": created["map"]["id"], "image": data_url(unrelated)})
    assert result == {"mapId": created["map"]["id"], "found": False}


def test_map_pixel_returns_original_color(rpc: tuple[dict[str, Any], FakeManager]) -> None:
    methods, _ = rpc
    image = np.full((40, 60, 3), (30, 120, 200), dtype=np.uint8)  # BGR
    map_id = methods[METHOD_NAV_MAP_CREATE]({"name": "取色图", "image": data_url(image)})["map"]["id"]

    pixel = methods[METHOD_NAV_MAP_PIXEL]({"id": map_id, "x": 10, "y": 5})
    assert pixel == {"x": 10, "y": 5, "rgb": [200, 120, 30], "hex": "#c8781e", "gray": 134}


def test_map_pixel_clamps_out_of_range(rpc: tuple[dict[str, Any], FakeManager]) -> None:
    methods, _ = rpc
    image = np.full((40, 60, 3), (0, 0, 0), dtype=np.uint8)
    map_id = methods[METHOD_NAV_MAP_CREATE]({"name": "边界图", "image": data_url(image)})["map"]["id"]

    assert methods[METHOD_NAV_MAP_PIXEL]({"id": map_id, "x": 999, "y": -5})["x"] == 59
    assert methods[METHOD_NAV_MAP_PIXEL]({"id": map_id, "x": 999, "y": -5})["y"] == 0


def test_map_pixel_rejects_non_numbers(rpc: tuple[dict[str, Any], FakeManager]) -> None:
    methods, _ = rpc
    image = np.full((40, 60, 3), (0, 0, 0), dtype=np.uint8)
    map_id = methods[METHOD_NAV_MAP_CREATE]({"name": "坏坐标图", "image": data_url(image)})["map"]["id"]

    with pytest.raises(ValueError, match="取色坐标无效"):
        methods[METHOD_NAV_MAP_PIXEL]({"id": map_id, "x": True, "y": 1})


def test_map_preset_auto_returns_usable_params(rpc: tuple[dict[str, Any], FakeManager]) -> None:
    methods, _ = rpc
    image = np.zeros((40, 60, 3), dtype=np.uint8)
    image[:, 30:] = 255
    map_id = methods[METHOD_NAV_MAP_CREATE]({"name": "预设图", "image": data_url(image)})["map"]["id"]

    result = methods[METHOD_NAV_MAP_PRESET]({"id": map_id, "preset": "auto"})["processing"]
    assert 0 <= result["levelBlack"] < result["levelWhite"] <= 255
    assert 1 <= result["threshold"] <= 255


def test_map_preset_default_and_unknown(rpc: tuple[dict[str, Any], FakeManager]) -> None:
    methods, _ = rpc
    image = np.full((20, 20, 3), 128, dtype=np.uint8)
    map_id = methods[METHOD_NAV_MAP_CREATE]({"name": "默认预设图", "image": data_url(image)})["map"]["id"]

    assert methods[METHOD_NAV_MAP_PRESET]({"id": map_id, "preset": "default"})["processing"] == Processing().to_dict()
    with pytest.raises(ValueError, match="未知的处理预设"):
        methods[METHOD_NAV_MAP_PRESET]({"id": map_id, "preset": "whatever"})


def test_facing_needs_roi(rpc: tuple[dict[str, Any], FakeManager]) -> None:
    """没框选朝向区域时报中文错误（轮廓法不强制标颜色，但必须有框）。"""
    methods, _ = rpc
    image = np.full((40, 60, 3), 70, dtype=np.uint8)
    map_id = methods[METHOD_NAV_MAP_CREATE]({"name": "未框选图", "image": data_url(image)})["map"]["id"]
    with pytest.raises(ValueError, match="还没有框选朝向用的区域"):
        methods[METHOD_NAV_FACING]({"id": map_id, "deviceId": "dev"})


def test_facing_finds_contour_angle(rpc: tuple[dict[str, Any], FakeManager]) -> None:
    """轮廓法：地图配好 roi，画面里中心有一个朝右的白色箭头。"""
    methods, manager = rpc
    image = np.full((40, 60, 3), 70, dtype=np.uint8)
    map_id = methods[METHOD_NAV_MAP_CREATE]({"name": "轮廓朝向图", "image": data_url(image)})["map"]["id"]
    methods[METHOD_NAV_MAP_SAVE]({"id": map_id, "patch": {"facing": {"roi": [0.7, 0.02, 0.25, 0.3], "radius": 0.2}}})

    frame = np.full((100, 100, 3), 60, dtype=np.uint8)
    # 箭头画在朝向选区（x 0.7~0.95、y 0.02~0.32）里，指向右
    cv2.fillPoly(frame, [np.array([[94, 17], [74, 11], [74, 23]], dtype=np.int32)], (255, 255, 255))
    manager.frame = frame

    result = methods[METHOD_NAV_FACING]({"id": map_id, "deviceId": "dev"})
    assert result["found"] is True
    assert abs(result["angle"] - 90) <= 25
    decoded = decode_frame_data_url(result["image"])
    assert decoded is not None
    assert decoded.shape[:2] == (result["height"], result["width"])
    np.testing.assert_array_equal(
        decoded,
        nav._facing_minimap({"deviceId": "dev"}, manager, None, nav.facing.FacingConfig(roi=(0.7, 0.02, 0.25, 0.3))),
    )


def test_facing_not_found_on_flat_frame(rpc: tuple[dict[str, Any], FakeManager]) -> None:
    methods, manager = rpc
    image = np.full((40, 60, 3), 70, dtype=np.uint8)
    map_id = methods[METHOD_NAV_MAP_CREATE]({"name": "空朝向图", "image": data_url(image)})["map"]["id"]
    methods[METHOD_NAV_MAP_SAVE]({"id": map_id, "patch": {"facing": {"roi": [0.7, 0.02, 0.25, 0.3]}}})
    manager.frame = np.full((100, 100, 3), 90, dtype=np.uint8)

    result = methods[METHOD_NAV_FACING]({"id": map_id, "deviceId": "dev"})
    assert result["mapId"] == map_id
    assert result["found"] is False
    assert result["image"].startswith("data:image/png;base64,")
    assert result["width"] > 0 and result["height"] > 0


def test_facing_sample_reads_pixel_from_live_frame(rpc: tuple[dict[str, Any], FakeManager]) -> None:
    """标箭头用的取色：按归一化坐标从设备当前帧取，返回 RGB。"""
    methods, manager = rpc
    image = np.full((40, 60, 3), 70, dtype=np.uint8)
    map_id = methods[METHOD_NAV_MAP_CREATE]({"name": "标箭头图", "image": data_url(image)})["map"]["id"]

    frame = np.full((100, 200, 3), 30, dtype=np.uint8)
    frame[:, :] = (10, 20, 30)  # BGR → RGB (30, 20, 10)
    manager.frame = frame

    result = methods[METHOD_NAV_FACING_SAMPLE]({"id": map_id, "deviceId": "dev", "x": 0.5, "y": 0.5})
    assert result == {"rgb": [30, 20, 10], "hex": "#1e140a"}


def test_facing_sample_rejects_bad_coords(rpc: tuple[dict[str, Any], FakeManager]) -> None:
    methods, manager = rpc
    image = np.full((40, 60, 3), 70, dtype=np.uint8)
    map_id = methods[METHOD_NAV_MAP_CREATE]({"name": "坏坐标图", "image": data_url(image)})["map"]["id"]
    manager.frame = np.zeros((10, 10, 3), dtype=np.uint8)

    with pytest.raises(ValueError, match="取色坐标无效"):
        methods[METHOD_NAV_FACING_SAMPLE]({"id": map_id, "deviceId": "dev", "x": "a", "y": 0.5})


def test_facing_sample_uses_displayed_snapshot(rpc: tuple[dict[str, Any], FakeManager]) -> None:
    methods, manager = rpc
    snapshot = np.full((30, 40, 3), (10, 20, 200), dtype=np.uint8)
    map_id = methods[METHOD_NAV_MAP_CREATE]({"name": "快照取色", "image": data_url(snapshot)})["map"]["id"]
    manager.frame = np.full((80, 100, 3), (200, 30, 10), dtype=np.uint8)
    result = methods[METHOD_NAV_FACING_SAMPLE](
        {"id": map_id, "deviceId": "dev", "image": data_url(snapshot), "x": 0.5, "y": 0.5}
    )
    assert result["rgb"] == [200, 20, 10]
    assert manager.requested == []


def test_facing_uses_unsaved_config(rpc: tuple[dict[str, Any], FakeManager]) -> None:
    methods, manager = rpc
    image = np.full((100, 100, 3), 60, dtype=np.uint8)
    cv2.fillPoly(image, [np.array([[72, 50], [39, 39], [39, 61]], dtype=np.int32)], (255, 255, 255))
    map_id = methods[METHOD_NAV_MAP_CREATE]({"name": "即时配置", "image": data_url(image)})["map"]["id"]
    manager.frame = image
    result = methods[METHOD_NAV_FACING](
        {"id": map_id, "deviceId": "dev", "config": {"roi": [0, 0, 1, 1], "offset": 30}}
    )
    assert result["found"] is True
    assert abs(result["angle"] - 120) < 15
    loaded = methods[METHOD_NAV_MAP_LOAD]({"id": map_id})["map"]
    assert loaded["facing"]["roi"] is None


def test_facing_rejects_bad_config(rpc: tuple[dict[str, Any], FakeManager]) -> None:
    methods, _ = rpc
    image = np.zeros((20, 20, 3), dtype=np.uint8)
    map_id = methods[METHOD_NAV_MAP_CREATE]({"name": "坏配置", "image": data_url(image)})["map"]["id"]
    with pytest.raises(ValueError, match="朝向配置无效"):
        methods[METHOD_NAV_FACING]({"id": map_id, "config": "bad"})
