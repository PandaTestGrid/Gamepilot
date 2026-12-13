"""导航地图存储：`<config_dir>/nav-maps/<id>/` 下 `map.png`（原图）+ `navmap.json`（元数据）。

图片读写一律走 `core.image_codec`（Python 文件 IO + cv2 编解码），**不用 `cv2.imread/imwrite`
直接碰路径**：中文/非 ASCII 路径在 Windows 上会因 ANSI 代码页写失败。地图目录用编译过的 id
正则反解校验，`..` 这类名字进不来。所有会改盘的操作由模块级 `threading.RLock` 串行化。
"""

from __future__ import annotations

import base64
import json
import os
import shutil
import threading
import uuid
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import cv2
import numpy as np

from ..config import config_dir
from ..core.image_codec import read_image_file, write_image_file
from . import map_coverage, model
from .facing import FacingConfig
from .model import MAX_WAYPOINTS, NavMap, Processing
from .processing import ensure_bgr8

#: 地图根目录（配置目录下）
NAV_MAPS_DIRNAME = "nav-maps"
#: 原图文件名
IMAGE_NAME = "map.png"
#: 元数据文件名（不含图片）
META_NAME = "navmap.json"
#: 原图存储上限：超过这个边长的按比例缩小后再存 PNG
MAX_IMAGE_SIDE = 32768
#: 预览长边上限（前端 `<img>` 显示用）
PREVIEW_MAX_SIDE = 1600

_LOCK = threading.RLock()


def maps_root() -> Path:
    """地图根目录：`<config_dir>/nav-maps`（运行时读环境变量，测试可隔离）。"""
    return Path(config_dir()) / NAV_MAPS_DIRNAME


def map_directory(map_id: str) -> Path:
    """地图 id → 目录；非法 id 直接拒绝（防目录穿越）。"""
    if not model.is_valid_map_id(map_id):
        raise ValueError(f"无效的地图 id：{map_id}")
    return maps_root() / map_id


def _now() -> str:
    return datetime.now(UTC).isoformat()


def _atomic_write(path: Path, content: bytes) -> None:
    """临时文件 + `os.replace` 原子替换，写一半崩掉也不会留下坏清单。"""
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(uuid.uuid4().hex + ".tmp")
    try:
        with temporary.open("wb") as handle:
            handle.write(content)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temporary, path)
    finally:
        if temporary.exists():
            temporary.unlink()


def _write_meta(directory: Path, navmap: NavMap) -> None:
    _atomic_write(directory / META_NAME, json.dumps(navmap.to_dict(), ensure_ascii=False, indent=2).encode("utf-8"))


def _read_meta(directory: Path, map_id: str) -> NavMap:
    try:
        with (directory / META_NAME).open(encoding="utf-8") as handle:
            document = json.load(handle)
    except FileNotFoundError:
        raise ValueError("地图不存在") from None
    except (OSError, ValueError) as error:
        raise ValueError(f"地图文件损坏：{map_id}") from error
    return NavMap.from_dict(document, map_id=map_id)


def _limit_side(image: np.ndarray, max_side: int) -> np.ndarray:
    """长边超过 `max_side` 时等比缩小；返回 BGR uint8。"""
    height, width = image.shape[:2]
    longest = max(height, width)
    if longest <= max_side:
        return image
    scale = max_side / longest
    size = (max(1, round(width * scale)), max(1, round(height * scale)))
    return cv2.resize(image, size, interpolation=cv2.INTER_AREA)


def list_maps(project_id: str | None = None) -> list[dict[str, Any]]:
    """列出所有地图（按 updatedAt 倒序）；坏目录 / 坏清单直接跳过。"""
    with _LOCK:
        root = maps_root()
        if not root.is_dir():
            return []
        items: list[dict[str, Any]] = []
        for child in root.iterdir():
            if not child.is_dir() or child.is_symlink() or not model.is_valid_map_id(child.name):
                continue
            try:
                navmap = _read_meta(child, child.name)
            except ValueError:
                continue
            if project_id is not None and navmap.project_id != project_id:
                continue
            items.append(
                {
                    "projectId": navmap.project_id,
                    "id": navmap.id,
                    "name": navmap.name,
                    "width": navmap.width,
                    "height": navmap.height,
                    "waypointCount": len(navmap.waypoints),
                    "updatedAt": navmap.updated_at,
                }
            )
        items.sort(key=lambda item: (str(item["updatedAt"]), str(item["id"])), reverse=True)
        return items


def create_from_image(name: str, image_bgr: np.ndarray, *, project_id: str = "default",
                      coverage: np.ndarray | None = None) -> NavMap:
    """用一张 BGR 图新建地图；在预算内保留原始像素，存 PNG。"""
    from .projects import require_project

    project_id = require_project(project_id)
    clean_name = name.strip() if isinstance(name, str) else ""
    if not clean_name:
        raise ValueError("地图名称不能为空")
    from .canvas import MAX_PIXELS

    image = ensure_bgr8(image_bgr)
    height, width = image.shape[:2]
    if max(height, width) > MAX_IMAGE_SIDE or height * width > MAX_PIXELS:
        raise ValueError("地图尺寸超过容量上限")
    mask = None if coverage is None else map_coverage.normalize(coverage, (height, width))
    map_id = model.new_map_id()
    timestamp = _now()
    navmap = NavMap(
        id=map_id,
        project_id=project_id,
        name=clean_name,
        width=int(width),
        height=int(height),
        created_at=timestamp,
        updated_at=timestamp,
    )
    with _LOCK:
        directory = maps_root() / map_id
        directory.mkdir(parents=True, exist_ok=False)
        write_image_file(directory / IMAGE_NAME, image)
        if mask is not None:
            map_coverage.save(directory, mask)
        _write_meta(directory, navmap)
    return navmap


def import_image(name: str, path: str, *, project_id: str = "default") -> NavMap:
    """从本机路径导入一张图当新地图；中文路径安全，读不到给中文错误。"""
    image = read_image_file(path)
    if image is None:
        raise ValueError(f"读不到图片：{path}")
    return create_from_image(name, image, project_id=project_id)


def load_map(map_id: str) -> tuple[NavMap, np.ndarray]:
    """读取地图元数据 + 原图；地图尺寸以真实图片为准（waypoint 同步 clamp）。"""
    directory = map_directory(map_id)
    navmap = _read_meta(directory, map_id)
    image = read_image_file(directory / IMAGE_NAME)
    if image is None:
        raise ValueError(f"地图图片缺失：{map_id}")
    image = ensure_bgr8(image)
    height, width = image.shape[:2]
    if (navmap.width, navmap.height) != (int(width), int(height)):
        navmap.width = int(width)
        navmap.height = int(height)
        navmap.waypoints = model.clamp_waypoints(navmap.waypoints, navmap.width, navmap.height)
    return navmap, image


def load_scan_seed(map_id: str, project_id: str) -> tuple[np.ndarray, np.ndarray]:
    """Load native map and coverage; reject cross-project continuation."""
    with _LOCK:
        navmap, image = load_map(map_id)
        if navmap.project_id != project_id:
            raise ValueError("底图不属于当前导航项目")
        coverage = map_coverage.load(map_directory(map_id), image)
        if not coverage.any():
            raise ValueError("底图没有可确认的覆盖区域，不能继续采集")
        return image, coverage


def save_patch(map_id: str, patch: dict[str, Any]) -> NavMap:
    """更新地图元数据（`name` / `processing` / `waypoints` / `minimapRoi` 按需替换）。"""
    with _LOCK:
        directory = map_directory(map_id)
        navmap = _read_meta(directory, map_id)
        name = patch.get("name")
        if isinstance(name, str) and name.strip():
            navmap.name = name.strip()
        if "processing" in patch:
            navmap.processing = Processing.from_dict(patch.get("processing"))
        if "waypoints" in patch:
            navmap.waypoints = model.parse_waypoints(patch.get("waypoints"), navmap.width, navmap.height)
        if "minimapRoi" in patch:
            navmap.minimap_roi = model.parse_minimap_roi(patch.get("minimapRoi"))
        if "facing" in patch:
            navmap.facing = FacingConfig.from_dict(patch.get("facing"))
        navmap.waypoints = navmap.waypoints[:MAX_WAYPOINTS]
        navmap.updated_at = _now()
        _write_meta(directory, navmap)
        return navmap


def delete_map(map_id: str) -> None:
    """删除整张地图（目录一并删掉）；不存在报中文错误。"""
    with _LOCK:
        directory = map_directory(map_id)
        if not directory.is_dir():
            raise ValueError("地图不存在")
        shutil.rmtree(directory)


def preview_data_url(image: np.ndarray, max_side: int = PREVIEW_MAX_SIDE) -> tuple[str, int, int]:
    """缩放成长边 ≤`max_side`，返回 `(PNG data URL, width, height)`；保留 BGRA 透明度。"""
    data = np.asarray(image)
    if data.ndim == 3 and data.shape[2] == 4:
        normalized = data if data.dtype == np.uint8 else np.clip(data, 0, 255).astype(np.uint8)
    else:
        normalized = ensure_bgr8(data)
    scaled = _limit_side(normalized, max(1, int(max_side)))
    height, width = scaled.shape[:2]
    ok, buffer = cv2.imencode(".png", scaled)
    if not ok:
        raise RuntimeError("预览图编码失败")
    encoded = base64.b64encode(buffer.tobytes()).decode("ascii")
    return f"data:image/png;base64,{encoded}", int(width), int(height)


def map_dict(navmap: NavMap) -> dict[str, Any]:
    """RPC 返回的地图形状（camelCase，不带 version / 图片）。"""
    return {
        "id": navmap.id,
        "projectId": navmap.project_id,
        "name": navmap.name,
        "width": navmap.width,
        "height": navmap.height,
        "createdAt": navmap.created_at,
        "updatedAt": navmap.updated_at,
        "processing": navmap.processing.to_dict(),
        "waypoints": [waypoint.to_dict() for waypoint in navmap.waypoints],
        "minimapRoi": navmap.minimap_roi,
        "facing": navmap.facing.to_dict(),
    }


__all__ = [
    "IMAGE_NAME",
    "MAX_IMAGE_SIDE",
    "META_NAME",
    "NAV_MAPS_DIRNAME",
    "PREVIEW_MAX_SIDE",
    "create_from_image",
    "delete_map",
    "import_image",
    "list_maps",
    "load_map",
    "map_dict",
    "map_directory",
    "maps_root",
    "preview_data_url",
    "save_patch",
]
