"""导航地图数据模型：`NavMap` / `Waypoint` / `Processing` 与容错序列化。

地图文件是用户目录里的普通 JSON：坏字段一律回落默认值（阈值 clamp 到 0..255、坐标 clamp
到地图内、waypoint id 去重、名字空则补默认、数量上限 500），**绝不因为一条坏记录让整张
地图打不开**。字段名用 camelCase（`createdAt` / `updatedAt`）与前端契约一致。
"""

from __future__ import annotations

import math
import re
import uuid
from collections.abc import Mapping
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any

from .facing import FacingConfig

MAP_VERSION = 1
#: 一张地图最多保存的 waypoint 数量（超出的直接截断）
MAX_WAYPOINTS = 500
MIN_THRESHOLD = 0
MAX_THRESHOLD = 255
#: 黑白调整的六色通道权重范围（PS 黑白调整：负值压暗、正值提亮）
MIN_BW = -100
MAX_BW = 100
#: 色阶灰度系数允许范围
MIN_GAMMA = 0.1
MAX_GAMMA = 9.99
#: 黑白六色通道的字段名（顺序固定，与 OpenCV 色相环对应）
BW_CHANNELS = ("red", "yellow", "green", "cyan", "blue", "magenta")
DEFAULT_MAP_NAME = "未命名地图"
#: 地图 id 是 uuid4 的 32 位小写 hex；从路径反解时必须校验，防目录穿越
_MAP_ID = re.compile(r"^[0-9a-f]{32}$")


def new_map_id() -> str:
    """新地图 id：`uuid4().hex`（32 位小写 hex）。"""
    return uuid.uuid4().hex


def is_valid_map_id(value: object) -> bool:
    """地图 id 是否合法（只认 32 位小写 hex）。"""
    return isinstance(value, str) and _MAP_ID.fullmatch(value) is not None


def _now() -> str:
    return datetime.now(UTC).isoformat()


def _mapping(raw: object) -> Mapping[str, Any]:
    return raw if isinstance(raw, Mapping) else {}


def _text(value: object, default: str) -> str:
    if isinstance(value, str) and value.strip():
        return value.strip()
    return default


def _timestamp(value: object) -> str:
    return value.strip() if isinstance(value, str) and value.strip() else _now()


def _as_int(value: object, default: int = 0) -> int:
    """宽容的整数转换：bool/字符串/非有限数都回落默认值。"""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return default
    if not math.isfinite(float(value)):
        return default
    return round(value)


def _clamp_coord(value: object, size: int) -> int:
    """地图像素坐标：非数字 → 0，越界 → 0..size-1（地图为空时只能取 0）。"""
    coord = _as_int(value, 0)
    return max(0, min(size - 1, coord)) if size > 0 else 0


def _unique_waypoint_id(seen: set[str]) -> str:
    while True:
        candidate = f"wp-{uuid.uuid4().hex[:8]}"
        if candidate not in seen:
            return candidate


def _as_float(value: object, default: float) -> float:
    """宽容的浮点转换：bool/字符串/非有限数都回落默认值。"""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return default
    number = float(value)
    return number if math.isfinite(number) else default


@dataclass
class Processing:
    """地图显示处理参数；默认等于原图（不做任何处理）。

    参数分三组，处理顺序 去噪 → 黑白 → 色阶 → 二值化 → 反相：

    - 黑白：六个颜色通道（红/黄/绿/青/蓝/洋红）的权重，-100 压暗、0 不变、+100 提亮；
    - 色阶：输入黑场/白场、灰度系数、输出黑场/白场；
    - 二值化：`threshold > 0` 时按阈值二值化。
    """

    grayscale: bool = False
    threshold: int = 0
    invert: bool = False
    denoise: bool = False
    bw_red: int = 0
    bw_yellow: int = 0
    bw_green: int = 0
    bw_cyan: int = 0
    bw_blue: int = 0
    bw_magenta: int = 0
    level_black: int = 0
    level_white: int = 255
    level_gamma: float = 1.0
    level_out_black: int = 0
    level_out_white: int = 255

    @property
    def bw_weights(self) -> tuple[int, int, int, int, int, int]:
        """按红/黄/绿/青/蓝/洋红的顺序返回权重。"""
        return (self.bw_red, self.bw_yellow, self.bw_green, self.bw_cyan, self.bw_blue, self.bw_magenta)

    @property
    def has_bw(self) -> bool:
        return any(weight != 0 for weight in self.bw_weights)

    @property
    def has_levels(self) -> bool:
        return (
            self.level_black > 0
            or self.level_white < 255
            or self.level_gamma != 1.0
            or self.level_out_black > 0
            or self.level_out_white < 255
        )

    def to_dict(self) -> dict[str, Any]:
        return {
            "grayscale": self.grayscale,
            "threshold": self.threshold,
            "invert": self.invert,
            "denoise": self.denoise,
            "bwRed": self.bw_red,
            "bwYellow": self.bw_yellow,
            "bwGreen": self.bw_green,
            "bwCyan": self.bw_cyan,
            "bwBlue": self.bw_blue,
            "bwMagenta": self.bw_magenta,
            "levelBlack": self.level_black,
            "levelWhite": self.level_white,
            "levelGamma": self.level_gamma,
            "levelOutBlack": self.level_out_black,
            "levelOutWhite": self.level_out_white,
        }

    @classmethod
    def from_dict(cls, raw: object) -> Processing:
        """容错反序列化：bool 只认 bool，数值 clamp 到合法范围，坏值回落默认。"""
        source = _mapping(raw)
        threshold = _as_int(source.get("threshold"), 0)
        level_black = max(0, min(254, _as_int(source.get("levelBlack"), 0)))
        level_white = max(1, min(255, _as_int(source.get("levelWhite"), 255)))
        if level_black >= level_white:
            level_black, level_white = 0, 255
        out_black = max(0, min(255, _as_int(source.get("levelOutBlack"), 0)))
        out_white = max(0, min(255, _as_int(source.get("levelOutWhite"), 255)))
        gamma = _as_float(source.get("levelGamma"), 1.0)
        return cls(
            grayscale=source.get("grayscale") is True,
            threshold=max(MIN_THRESHOLD, min(MAX_THRESHOLD, threshold)),
            invert=source.get("invert") is True,
            denoise=source.get("denoise") is True,
            bw_red=_bw(source.get("bwRed")),
            bw_yellow=_bw(source.get("bwYellow")),
            bw_green=_bw(source.get("bwGreen")),
            bw_cyan=_bw(source.get("bwCyan")),
            bw_blue=_bw(source.get("bwBlue")),
            bw_magenta=_bw(source.get("bwMagenta")),
            level_black=level_black,
            level_white=level_white,
            level_gamma=max(MIN_GAMMA, min(MAX_GAMMA, gamma)),
            level_out_black=out_black,
            level_out_white=out_white,
        )


def _bw(value: object) -> int:
    """黑白通道权重：clamp 到 -100..100。"""
    return max(MIN_BW, min(MAX_BW, _as_int(value, 0)))


@dataclass
class Waypoint:
    """地图上的一个路点（地图像素坐标，整数）。"""

    id: str
    name: str
    x: int
    y: int

    def to_dict(self) -> dict[str, Any]:
        return {"id": self.id, "name": self.name, "x": self.x, "y": self.y}


def parse_waypoints(raw: object, width: int, height: int) -> list[Waypoint]:
    """容错解析 waypoint 列表：id 去重/自动生成、名字补默认、坐标 clamp、数量上限 500。"""
    if not isinstance(raw, list):
        return []
    result: list[Waypoint] = []
    seen: set[str] = set()
    for item in raw[:MAX_WAYPOINTS]:
        if not isinstance(item, Mapping):
            continue
        identifier = item.get("id")
        candidate = identifier.strip() if isinstance(identifier, str) else ""
        if not candidate or candidate in seen:
            candidate = _unique_waypoint_id(seen)
        seen.add(candidate)
        result.append(
            Waypoint(
                id=candidate,
                name=_text(item.get("name"), f"路点 {len(result) + 1}"),
                x=_clamp_coord(item.get("x"), width),
                y=_clamp_coord(item.get("y"), height),
            )
        )
    return result


def clamp_waypoints(waypoints: list[Waypoint], width: int, height: int) -> list[Waypoint]:
    """把已有 waypoint 的坐标重新 clamp 到给定地图尺寸内（图片尺寸变了时用）。"""
    return [
        Waypoint(
            id=waypoint.id, name=waypoint.name, x=_clamp_coord(waypoint.x, width), y=_clamp_coord(waypoint.y, height)
        )
        for waypoint in waypoints[:MAX_WAYPOINTS]
    ]


def parse_minimap_roi(raw: object) -> list[float] | None:
    """容错解析归一化小地图 ROI `[x, y, w, h]`。

    只认 4 个有限数字（bool 不算）；各值 clamp 到 0..1，`w`/`h` 再夹到 `1-x`/`1-y`
    保证 `x+w ≤ 1`、`y+h ≤ 1`；夹完没有面积（或结构不对）就返回 None。
    """
    if not isinstance(raw, (list, tuple)) or len(raw) != 4:
        return None
    values: list[float] = []
    for item in raw:
        if isinstance(item, bool) or not isinstance(item, (int, float)):
            return None
        number = float(item)
        if not math.isfinite(number):
            return None
        values.append(min(1.0, max(0.0, number)))
    x, y, width, height = values
    width = min(width, 1.0 - x)
    height = min(height, 1.0 - y)
    if width <= 0.0 or height <= 0.0:
        return None
    return [x, y, width, height]


@dataclass
class NavMap:
    """一张导航地图的元数据（图片本身另存为 `map.png`，不写进 JSON）。"""

    id: str
    name: str
    width: int
    height: int
    created_at: str
    updated_at: str
    processing: Processing = field(default_factory=Processing)
    waypoints: list[Waypoint] = field(default_factory=list)
    #: 小地图采集时用的归一化选区 `[x, y, w, h]`（未采集过的地图为 None）
    minimap_roi: list[float] | None = None
    #: 朝向检测配置（箭头颜色 / 搜索半径 / 角度偏移 / 方向）
    facing: FacingConfig = field(default_factory=FacingConfig)
    version: int = MAP_VERSION
    project_id: str = "default"

    def to_dict(self) -> dict[str, Any]:
        """持久化形状（含 version；RPC 返回用 `store.map_dict`，不含 version）。"""
        return {
            "version": self.version,
            "projectId": self.project_id,
            "id": self.id,
            "name": self.name,
            "width": self.width,
            "height": self.height,
            "createdAt": self.created_at,
            "updatedAt": self.updated_at,
            "processing": self.processing.to_dict(),
            "waypoints": [waypoint.to_dict() for waypoint in self.waypoints],
            "minimapRoi": self.minimap_roi,
            "facing": self.facing.to_dict(),
        }

    @classmethod
    def from_dict(
        cls,
        raw: object,
        *,
        map_id: str | None = None,
        width: int | None = None,
        height: int | None = None,
    ) -> NavMap:
        """容错反序列化；`map_id` / `width` / `height` 给定时以调用方（目录名、真实图片）为准。"""
        source = _mapping(raw)
        resolved_width = max(0, width if width is not None else _as_int(source.get("width"), 0))
        resolved_height = max(0, height if height is not None else _as_int(source.get("height"), 0))
        identifier = str(map_id) if is_valid_map_id(map_id) else ""
        if not identifier:
            raw_id = source.get("id")
            identifier = str(raw_id) if is_valid_map_id(raw_id) else new_map_id()
        return cls(
            id=identifier,
            project_id=source.get("projectId") if source.get("projectId") == "default" or is_valid_map_id(source.get("projectId")) else "default",
            name=_text(source.get("name"), DEFAULT_MAP_NAME),
            width=resolved_width,
            height=resolved_height,
            created_at=_timestamp(source.get("createdAt")),
            updated_at=_timestamp(source.get("updatedAt")),
            processing=Processing.from_dict(source.get("processing")),
            waypoints=parse_waypoints(source.get("waypoints"), resolved_width, resolved_height),
            minimap_roi=parse_minimap_roi(source.get("minimapRoi")),
            facing=FacingConfig.from_dict(source.get("facing")),
        )
