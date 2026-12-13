"""导航地图存储：create/list/load/save 往返、waypoint 容错、delete、非法 id、preview 上限。"""

from __future__ import annotations

import re
from pathlib import Path
from typing import Any

import numpy as np
import pytest

from gamepilot.core.image_codec import write_image_file
from gamepilot.nav import store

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
PROCESSING_KEYS = {
    "grayscale",
    "threshold",
    "invert",
    "denoise",
    "bwRed",
    "bwYellow",
    "bwGreen",
    "bwCyan",
    "bwBlue",
    "bwMagenta",
    "levelBlack",
    "levelWhite",
    "levelGamma",
    "levelOutBlack",
    "levelOutWhite",
}


@pytest.fixture(autouse=True)
def isolated_config(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    monkeypatch.setenv("GAMEPILOT_CONFIG_DIR", str(tmp_path))


def image(width: int = 64, height: int = 48, color: tuple[int, int, int] = (10, 20, 30)) -> np.ndarray:
    return np.full((height, width, 3), color, np.uint8)


def test_create_list_load_save_roundtrip(tmp_path: Path) -> None:
    created = store.create_from_image("主城", image())
    assert re.fullmatch(r"[0-9a-f]{32}", created.id)
    assert (created.width, created.height) == (64, 48)
    assert created.processing.to_dict() == {"grayscale": False, "threshold": 0, "invert": False, "denoise": False, "bwRed": 0, "bwYellow": 0, "bwGreen": 0, "bwCyan": 0, "bwBlue": 0, "bwMagenta": 0, "levelBlack": 0, "levelWhite": 255, "levelGamma": 1.0, "levelOutBlack": 0, "levelOutWhite": 255}

    directory = tmp_path / "nav-maps" / created.id
    assert (directory / "map.png").is_file()
    assert (directory / "navmap.json").is_file()

    assert store.list_maps() == [
        {
            "id": created.id,
            "projectId": "default",
            "name": "主城",
            "width": 64,
            "height": 48,
            "waypointCount": 0,
            "updatedAt": created.updated_at,
        }
    ]

    loaded, loaded_image = store.load_map(created.id)
    assert loaded.to_dict() == created.to_dict()
    assert np.array_equal(loaded_image, image())

    saved = store.save_patch(
        created.id,
        {
            "name": "主城 v2",
            "processing": {"grayscale": True, "threshold": 300},
            "waypoints": [{"id": "a", "name": "入口", "x": 10, "y": 20}],
            "minimapRoi": [0.1, 0.2, 0.3, 0.4],
        },
    )
    assert saved.name == "主城 v2"
    assert saved.processing.grayscale is True
    assert saved.processing.threshold == 255
    assert saved.minimap_roi == [0.1, 0.2, 0.3, 0.4]
    assert [(point.id, point.name, point.x, point.y) for point in saved.waypoints] == [("a", "入口", 10, 20)]
    reloaded, _ = store.load_map(created.id)
    assert reloaded.name == "主城 v2"
    assert reloaded.processing.threshold == 255
    assert reloaded.minimap_roi == [0.1, 0.2, 0.3, 0.4]

    payload = store.map_dict(reloaded)
    assert set(payload) == MAP_KEYS
    assert set(payload["processing"]) == PROCESSING_KEYS
    assert payload["waypoints"] == [{"id": "a", "name": "入口", "x": 10, "y": 20}]
    assert payload["minimapRoi"] == [0.1, 0.2, 0.3, 0.4]


def test_minimap_roi_is_clamped_and_tolerated() -> None:
    created = store.create_from_image("ROI", image())
    assert store.map_dict(created)["minimapRoi"] is None

    clamped = store.save_patch(created.id, {"minimapRoi": [0.8, 0.85, 0.5, 0.5]})
    assert clamped.minimap_roi == pytest.approx([0.8, 0.85, 0.2, 0.15])

    for bad in ([0.9, 0.9, 0.5, 0.5, 0.1], "roi", None, [0.1, 0.2, "0.3", 0.4], [True, 0, 0.2, 0.2]):
        cleared = store.save_patch(created.id, {"minimapRoi": bad})
        assert cleared.minimap_roi is None
    # x 被 clamp 到 1 后没有面积 → None
    assert store.save_patch(created.id, {"minimapRoi": [1.2, 0.1, 0.2, 0.2]}).minimap_roi is None


def test_list_maps_is_sorted_by_updated_at_desc() -> None:
    first = store.create_from_image("一", image())
    second = store.create_from_image("二", image())
    store.save_patch(first.id, {"name": "一改"})
    assert [item["id"] for item in store.list_maps()] == [first.id, second.id]


def test_waypoints_dedupe_clamp_and_default_names() -> None:
    created = store.create_from_image("路径", image())
    saved = store.save_patch(
        created.id,
        {
            "waypoints": [
                {"id": "dup", "name": "起点", "x": 5, "y": 6},
                {"id": "dup", "x": 9999, "y": -10},
                {"x": 3.7, "y": 4},
                {"id": "keep", "name": "   ", "x": 0, "y": 0},
            ]
        },
    )
    ids = [point.id for point in saved.waypoints]
    assert len(ids) == len(set(ids))
    assert "dup" in ids and "keep" in ids
    assert all(0 <= point.x < 64 and 0 <= point.y < 48 for point in saved.waypoints)

    duplicate = saved.waypoints[1]
    assert (duplicate.x, duplicate.y, duplicate.name) == (63, 0, "路点 2")
    assert (saved.waypoints[2].x, saved.waypoints[2].name) == (4, "路点 3")
    assert saved.waypoints[3].name == "路点 4"


def test_waypoint_limit_is_500() -> None:
    created = store.create_from_image("多", image())
    saved = store.save_patch(created.id, {"waypoints": [{"x": 1, "y": 1} for _ in range(600)]})
    assert len(saved.waypoints) == 500


def test_delete_map() -> None:
    created = store.create_from_image("删", image())
    store.delete_map(created.id)
    assert store.list_maps() == []
    with pytest.raises(ValueError, match="地图不存在"):
        store.load_map(created.id)
    with pytest.raises(ValueError, match="地图不存在"):
        store.delete_map(created.id)


@pytest.mark.parametrize(
    "bad",
    ["..", "../x", "..\\evil", "", "0" * 31, "0" * 33, "A" * 32, "0123456789abcdef0123456789abcdeZ"],
)
def test_invalid_map_id_is_rejected(bad: str) -> None:
    with pytest.raises(ValueError, match="无效的地图 id"):
        store.load_map(bad)
    with pytest.raises(ValueError, match="无效的地图 id"):
        store.save_patch(bad, {})
    with pytest.raises(ValueError, match="无效的地图 id"):
        store.delete_map(bad)


def test_preview_long_side_is_limited_to_1600() -> None:
    created = store.create_from_image("大图", image(2000, 500))
    _, loaded_image = store.load_map(created.id)
    preview, width, height = store.preview_data_url(loaded_image)
    assert preview.startswith("data:image/png;base64,")
    assert (width, height) == (1600, 400)
    assert max(width, height) <= 1600
    # 小图不放大
    _, width, height = store.preview_data_url(image(64, 48))
    assert (width, height) == (64, 48)


def test_long_capture_is_preserved_before_storage() -> None:
    native = image(9000, 10)
    created = store.create_from_image("长图", native)
    assert (created.width, created.height) == (9000, 10)
    _, loaded = store.load_map(created.id)
    assert np.array_equal(loaded, native)


def test_import_image_reads_chinese_path(tmp_path: Path) -> None:
    source = tmp_path / "中文目录" / "地图.png"
    source.parent.mkdir()
    write_image_file(source, image(30, 20, (1, 2, 3)))

    imported = store.import_image("导入", str(source))
    assert (imported.width, imported.height) == (30, 20)
    _, loaded_image = store.load_map(imported.id)
    assert np.array_equal(loaded_image, image(30, 20, (1, 2, 3)))

    with pytest.raises(ValueError, match="读不到图片"):
        store.import_image("缺", str(tmp_path / "没有.png"))


def test_list_skips_foreign_and_broken_directories(tmp_path: Path) -> None:
    root = tmp_path / "nav-maps"
    (root / "not-a-map").mkdir(parents=True)
    broken = root / ("a" * 32)
    broken.mkdir()
    (broken / "navmap.json").write_text("{oops", encoding="utf-8")

    valid = store.create_from_image("好", image())
    assert [item["id"] for item in store.list_maps()] == [valid.id]

def test_facing_config_roundtrips_through_map(tmp_path: Any, monkeypatch: pytest.MonkeyPatch) -> None:
    """朝向配置跟着地图存：写进去、重读还在，坏值回落默认。"""
    monkeypatch.setenv("GAMEPILOT_CONFIG_DIR", str(tmp_path))
    created = store.create_from_image("朝向配置图", np.full((40, 60, 3), 100, dtype=np.uint8))
    assert store.map_dict(created)["facing"]["color"] is None

    saved = store.save_patch(created.id, {"facing": {"color": [255, 200, 0], "radius": 0.3, "offset": 15}})
    assert saved.facing.color == (255, 200, 0)
    assert saved.facing.radius == 0.3
    assert saved.facing.offset == 15

    reloaded = store.load_map(created.id)[0]
    assert reloaded.facing.color == (255, 200, 0)
    assert store.save_patch(created.id, {"facing": {"radius": "bad"}}).facing.color is None
