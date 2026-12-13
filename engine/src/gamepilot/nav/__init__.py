"""导航地图引擎能力（自动寻路）：地图存储、图像处理、多图拼接。

对外只导出数据模型、处理函数与拼接函数；存储细节用 `gamepilot.nav.store` 模块访问。
"""

from __future__ import annotations

from .model import NavMap, Processing, Waypoint
from .processing import apply_processing, normalize_processing
from .stitch import stitch_images

__all__ = ["NavMap", "Processing", "Waypoint", "apply_processing", "normalize_processing", "stitch_images"]
