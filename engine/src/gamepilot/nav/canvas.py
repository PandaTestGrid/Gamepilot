"""拼接画布：把已对齐的帧累积成一张大图。

- 每个世界像素只取首次观察的原始 BGR 像素；重叠区不平均、不重采样。
  接缝就是既有 coverage 的边界，只有未知区域从新帧补入。
- 不猜测背景、不去除前景或固定栏：首次观察的遮挡会保留，而不会制造半透明重影。
  未知区域在成图里为黑色，覆盖图 `coverage()` 如实告知。
- 画布按需向四周扩张，坐标用世界坐标（可为负）；长边超过上限时拒绝增长。
"""

from __future__ import annotations

import cv2
import numpy as np

#: 画布长边上限
MAX_SIDE = 32768
#: Native BGR + coverage require 4 bytes/pixel; also bound dense-map area.
MAX_PIXELS = 128 * 1024 * 1024
#: 每次扩张在需要的范围外多留的余量，避免逐像素反复分配
GROW_MARGIN = 64


class CanvasLimitError(Exception):
    """再放置这一帧会让画布超过 `MAX_SIDE`。"""


class Canvas:
    def __init__(self) -> None:
        self._sum: np.ndarray | None = None
        self._count: np.ndarray | None = None
        self._origin = (0, 0)
        self.revision = 0
        # Unlike placement revision, known-region revisits do not invalidate
        # immutable image/coverage snapshots or their encoded display preview.
        self.content_revision = 0
        #: 已被放置帧覆盖的外接框 (min_x, min_y, max_x, max_y)，世界坐标
        self._bounds: tuple[int, int, int, int] | None = None

    @property
    def empty(self) -> bool:
        return self._bounds is None

    @property
    def origin(self) -> tuple[int, int]:
        """`image()` 左上角的世界坐标（不含预分配余量）；空画布为 (0, 0)。"""
        return (0, 0) if self._bounds is None else self._bounds[:2]

    @property
    def size(self) -> tuple[int, int]:
        """已覆盖区域的 (宽, 高)；没有内容时 (0, 0)。"""
        if self._bounds is None:
            return (0, 0)
        min_x, min_y, max_x, max_y = self._bounds
        return (max_x - min_x, max_y - min_y)

    def seed(self, image: np.ndarray, coverage: np.ndarray) -> None:
        """Restore native pixels and exact coverage, not a synthetic capture frame."""
        if not self.empty:
            raise ValueError("画布已有内容，不能载入底图")
        height, width = image.shape[:2]
        mask = np.asarray(coverage, dtype=bool)
        if mask.shape != (height, width) or not mask.any():
            raise ValueError("地图覆盖掩码无效或为空")
        self._reserve(0, 0, width, height)
        assert self._sum is not None and self._count is not None
        x, y = -self._origin[0], -self._origin[1]
        self._sum[y:y + height, x:x + width] = image
        self._count[y:y + height, x:x + width] = mask
        self._bounds = (0, 0, width, height)
        self.revision += 1
        self.content_revision += 1

    def place(self, frame: np.ndarray, position: tuple[int, int]) -> None:
        """把整帧放到世界坐标 `position`（帧左上角）。"""
        height, width = frame.shape[:2]
        x, y = position
        self._reserve(x, y, x + width, y + height)
        assert self._sum is not None and self._count is not None
        region = (slice(y - self._origin[1], y - self._origin[1] + height), slice(x - self._origin[0], x - self._origin[0] + width))
        unseen = self._count[region] == 0
        if unseen.any():
            self._sum[region][unseen] = frame[unseen]
            self._count[region][unseen] = 1.0
            self.content_revision += 1
        bounds = (x, y, x + width, y + height)
        if self._bounds is None:
            self._bounds = bounds
        else:
            self._bounds = (
                min(self._bounds[0], x),
                min(self._bounds[1], y),
                max(self._bounds[2], x + width),
                max(self._bounds[3], y + height),
            )

        self.revision += 1

    def image(self) -> np.ndarray | None:
        """已覆盖区域的当前成图（BGR uint8）；没有内容返回 None。"""
        view = self._view(self._sum)
        counts = self._view(self._count)
        if view is None or counts is None:
            return None
        # First-writer storage already contains native uint8 pixels, not sums.
        return view.copy()

    def coverage(self) -> np.ndarray | None:
        """与 `image()` 同尺寸的布尔图：True 表示这个像素被至少一帧看到。"""
        counts = self._view(self._count)
        return None if counts is None else counts > 0

    def crop(self, left: int, top: int, width: int, height: int) -> tuple[np.ndarray, np.ndarray]:
        """取世界坐标下的一块（超出画布的部分补 0）：返回 (灰度成图, 覆盖掩码)。"""
        gray = np.zeros((height, width), dtype=np.uint8)
        seen = np.zeros((height, width), dtype=bool)
        if self._sum is None or self._count is None:
            return gray, seen
        canvas_height, canvas_width = self._count.shape
        src_left = max(left - self._origin[0], 0)
        src_top = max(top - self._origin[1], 0)
        src_right = min(left - self._origin[0] + width, canvas_width)
        src_bottom = min(top - self._origin[1] + height, canvas_height)
        if src_right <= src_left or src_bottom <= src_top:
            return gray, seen
        dst_left = src_left - (left - self._origin[0])
        dst_top = src_top - (top - self._origin[1])
        counts = self._count[src_top:src_bottom, src_left:src_right]
        # Counts are exactly 0/1 under the first-source contract; no averaging
        # or full-color division is needed to read original native pixels.
        colors = self._sum[src_top:src_bottom, src_left:src_right]
        # Match native source conversion exactly; float truncation introduces a
        # different gray raster and can change fractional feature measurements.
        luminance = cv2.cvtColor(colors, cv2.COLOR_BGR2GRAY)
        rows = slice(dst_top, dst_top + counts.shape[0])
        cols = slice(dst_left, dst_left + counts.shape[1])
        gray[rows, cols] = luminance
        seen[rows, cols] = counts > 0
        return gray, seen

    def crop_native(self, left: int, top: int, width: int, height: int) -> tuple[np.ndarray, np.ndarray]:
        """Return only the requested native BGR ROI and its first-write coverage."""
        pixels = np.zeros((height, width, 3), np.uint8)
        seen = np.zeros((height, width), bool)
        if self._sum is None or self._count is None:
            return pixels, seen
        x, y = left - self._origin[0], top - self._origin[1]
        x0, y0 = max(x, 0), max(y, 0)
        x1, y1 = min(x + width, self._count.shape[1]), min(y + height, self._count.shape[0])
        if x1 > x0 and y1 > y0:
            rows, cols = slice(y0 - y, y1 - y), slice(x0 - x, x1 - x)
            pixels[rows, cols] = self._sum[y0:y1, x0:x1]
            seen[rows, cols] = self._count[y0:y1, x0:x1] > 0
        return pixels, seen

    def _view(self, array: np.ndarray | None) -> np.ndarray | None:
        if array is None or self._bounds is None:
            return None
        min_x, min_y, max_x, max_y = self._bounds
        left = min_x - self._origin[0]
        top = min_y - self._origin[1]
        return array[top : top + (max_y - min_y), left : left + (max_x - min_x)]

    def _reserve(self, min_x: int, min_y: int, max_x: int, max_y: int) -> None:
        """保证画布覆盖给定世界范围；已覆盖则什么都不做，超限抛 `CanvasLimitError`。"""
        bounds = (min_x, min_y, max_x, max_y)
        if self._bounds is not None:
            bx, by, br, bb = self._bounds
            bounds = (min(min_x, bx), min(min_y, by), max(max_x, br), max(max_y, bb))
        content_width, content_height = bounds[2] - bounds[0], bounds[3] - bounds[1]
        if max(content_width, content_height) > MAX_SIDE or content_width * content_height > MAX_PIXELS:
            raise CanvasLimitError
        if self._sum is None or self._count is None:
            left, top, right, bottom = min_x - GROW_MARGIN, min_y - GROW_MARGIN, max_x + GROW_MARGIN, max_y + GROW_MARGIN
        else:
            canvas_height, canvas_width = self._count.shape
            cur_left, cur_top = self._origin
            cur_right, cur_bottom = cur_left + canvas_width, cur_top + canvas_height
            if min_x >= cur_left and min_y >= cur_top and max_x <= cur_right and max_y <= cur_bottom:
                return
            left = min(cur_left, min_x - GROW_MARGIN)
            top = min(cur_top, min_y - GROW_MARGIN)
            right = max(cur_right, max_x + GROW_MARGIN)
            bottom = max(cur_bottom, max_y + GROW_MARGIN)
        width, height = right - left, bottom - top
        # Growth padding must not turn an otherwise legal image into a budget overflow.
        if width * height > MAX_PIXELS:
            left, top, right, bottom = bounds
            width, height = content_width, content_height
        new_sum = np.zeros((height, width, 3), dtype=np.uint8)
        new_count = np.zeros((height, width), dtype=bool)
        if self._sum is not None and self._count is not None:
            # Copy only the intersection: optional growth margins can be trimmed.
            old_left, old_top = self._origin
            x0, y0 = max(left, old_left), max(top, old_top)
            x1 = min(right, old_left + self._count.shape[1])
            y1 = min(bottom, old_top + self._count.shape[0])
            target = (slice(y0 - top, y1 - top), slice(x0 - left, x1 - left))
            source = (slice(y0 - old_top, y1 - old_top), slice(x0 - old_left, x1 - old_left))
            new_sum[target] = self._sum[source]
            new_count[target] = self._count[source]
        self._sum, self._count, self._origin = new_sum, new_count, (left, top)


__all__ = ["GROW_MARGIN", "MAX_SIDE", "Canvas", "CanvasLimitError"]
