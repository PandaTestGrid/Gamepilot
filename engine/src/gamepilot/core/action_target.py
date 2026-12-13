"""双引擎共用的「动作落点」解析（纯函数）。

`state_machine.Engine`（legacy 图模式）与 `flow_engine.FlowEngine`（步骤链）对
「这一步到底点哪里」的规则必须完全一致：目标识别器 / 归一化矩形 / 显式坐标三选一，
多目标时按 `core/selection.py` 的策略挑。

这里只放**与引擎无关**的纯计算；两个引擎的差异留在各自引擎里，别往这里塞：
- flow 会把选择结果记进 `_last_selection` telemetry，state 不记（多余字段只会污染事件）；
- flow 的 `random_in_rect`（在矩形内随机取点）用 `randomize=True` 显式开启，
  state 保持旧行为（永远取矩形中心）；
- 「目标没命中就失败」是两者共有的语义（点错地方比不点更糟）；swipe 终点允许
  `allow_auto=True` 退化成反向自动滑动，也一致。
"""

from __future__ import annotations

import random
from collections.abc import Mapping
from dataclasses import dataclass, field
from typing import Any

from .actions import Action
from .frame import Detection
from .selection import select_rects

Point = tuple[float, float]

#: 递归类型只需要「按标签查识别器、取它录制时的 roi」；具体识别器类型不重要。
RecognizerLookup = Mapping[str, object]
DetectionLookup = Mapping[str, Detection]


@dataclass(frozen=True)
class TargetResolution:
    """一次落点解析的结果。

    `selection` 是给 flow 的 telemetry（策略/候选数/实际选中框）；没走识别器命中
    分支时为 None —— 引擎应保持自己原来的 `_last_selection` 不变，而不是清空。
    """

    points: list[Point] = field(default_factory=list)
    selection: dict[str, Any] | None = None


def anchor_of(recognizers: RecognizerLookup, label: str) -> Point | None:
    """「离录制位置最近」的锚点：识别器录制时框选区域的中心。"""
    recognizer = recognizers.get(label)
    roi = getattr(recognizer, "roi", None)
    if roi is None:
        return None
    return (roi.cx, roi.cy)


def _select(detection: Detection, action: Action, *, anchor: Point | None) -> tuple[list[Point], dict[str, Any]]:
    rects = select_rects(detection, action.strategy, anchor=anchor, index=action.index)
    selection: dict[str, Any] = {
        "strategy": action.strategy,
        "candidates": len(detection.all_rects()),
        "picked": [rect.to_list() for rect in rects],
    }
    return [rect.center for rect in rects], selection


def _rect_or_coord(action: Action, x: float | None, y: float | None, *, randomize: bool) -> Point | None:
    if action.rect is not None:
        rect = action.rect
        if randomize:
            width = max(float(rect[2]), 1e-6)
            height = max(float(rect[3]), 1e-6)
            return (
                min(1.0, max(0.0, float(rect[0]) + random.uniform(0.0, width))),
                min(1.0, max(0.0, float(rect[1]) + random.uniform(0.0, height))),
            )
        return (rect[0] + rect[2] / 2, rect[1] + rect[3] / 2)
    if x is not None and y is not None:
        return (x, y)
    return None


def resolve_points(
    detections: DetectionLookup,
    recognizers: RecognizerLookup,
    action: Action,
    target: str | None,
    x: float | None,
    y: float | None,
) -> TargetResolution:
    """多目标策略下的落点列表（`all` 可能返回多个）。目标没命中直接报错。"""
    if not target:
        return TargetResolution([resolve_point(detections, recognizers, action, None, x, y).points[0]])
    detection = detections.get(target)
    if detection is None:
        raise ValueError(f"目标 {target} 当前没有命中，无法定位")
    points, selection = _select(detection, action, anchor=anchor_of(recognizers, target))
    return TargetResolution(points, selection)


def resolve_point(
    detections: DetectionLookup,
    recognizers: RecognizerLookup,
    action: Action,
    target: str | None,
    x: float | None,
    y: float | None,
    *,
    allow_auto: bool = False,
    randomize: bool = False,
) -> TargetResolution:
    """把「目标标签 / 矩形 / 坐标」统一解析成一个归一化点。

    `allow_auto=True`（滑动终点用）：标签没命中、也没给坐标时，退化成
    「沿同一条线的反向滑动」，总比什么都不做强。
    """
    if target:
        detection = detections.get(target)
        if detection is not None:
            points, selection = _select(detection, action, anchor=anchor_of(recognizers, target))
            return TargetResolution([points[0]], selection)
        if not allow_auto:
            raise ValueError(f"目标 {target} 当前没有命中，无法定位")
    point = _rect_or_coord(action, x, y, randomize=randomize)
    if point is not None:
        return TargetResolution([point])
    if allow_auto:
        return TargetResolution([(0.5, 0.5)])
    raise ValueError(f"{action.type} 缺少可定位的目标: {action.to_dict()}")
