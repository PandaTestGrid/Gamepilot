"""双引擎「动作落点」parity：`Engine`（legacy 图）与 `FlowEngine`（步骤链）必须点同一个点。

`core/action_target.py` 是两者共用的唯一实现；这里钉住：
- 相同 action/detection 下 `_resolve_points` / `_resolve_point` 结果逐字一致（含多目标策略、
  锚点最近、矩形/坐标兜底、swipe 终点 allow_auto 退化）；
- 目标没命中时两边都 fail-fast（不偷偷退回坐标）；
- 差异**刻意留在各自引擎**、不合并：flow 记录 selection telemetry / 支持 `random_in_rect`，
  state 不记录、永远取矩形中心；失败处理语义也各自保留（flow 抛给调用方判断步骤失败，
  state 记 `action_failed` 后继续由后续帧恢复）。
"""

from __future__ import annotations

import random
from typing import Any

import pytest

from gamepilot.core import action_target
from gamepilot.core.actions import Action
from gamepilot.core.flow.flow_engine import FlowEngine
from gamepilot.core.frame import Detection
from gamepilot.core.geometry import Rect
from gamepilot.core.graph import Edge, Graph
from gamepilot.core.recognizer import YoloRecognizer
from gamepilot.core.state_machine import Engine
from gamepilot.devices.synthetic_test import SyntheticController


def _detection(rects: list[Rect] | None = None, *, ambiguous: bool = False) -> Detection:
    boxes = rects if rects is not None else [Rect(0.2, 0.2, 0.1, 0.1)]
    return Detection(label="t", rect=boxes[0], score=0.9, candidates=boxes, ambiguous=ambiguous)


def _pair(roi: Rect | None = None) -> tuple[Engine, FlowEngine]:
    """两个引擎各用一份独立图（识别器/命中都单独注入），锚点 roi 相同。"""
    state = Engine(Graph.empty(""), SyntheticController())
    flow = FlowEngine(Graph.empty(""), SyntheticController())
    if roi is not None:
        state.graph.recognizers["t"] = YoloRecognizer(label="t", classes=["monster"], roi=roi)
        flow.graph.recognizers["t"] = YoloRecognizer(label="t", classes=["monster"], roi=roi)
    return state, flow


_THREE_BOXES = [
    Rect(0.05, 0.05, 0.1, 0.1),
    Rect(0.40, 0.40, 0.1, 0.1),
    Rect(0.70, 0.70, 0.1, 0.1),
]

_PARITY_CASES: list[tuple[dict[str, Any], dict[str, Detection], Rect | None]] = [
    # 识别器命中：auto / all / nth / last / 极值 / 最近
    ({"type": "click", "target": "t"}, {"t": _detection()}, None),
    ({"type": "click", "target": "t", "strategy": "all"}, {"t": _detection(_THREE_BOXES)}, None),
    ({"type": "click", "target": "t", "strategy": "first"}, {"t": _detection(_THREE_BOXES)}, None),
    ({"type": "click", "target": "t", "strategy": "last"}, {"t": _detection(_THREE_BOXES)}, None),
    ({"type": "click", "target": "t", "strategy": "nth", "index": 2}, {"t": _detection(_THREE_BOXES)}, None),
    ({"type": "click", "target": "t", "strategy": "leftmost"}, {"t": _detection(_THREE_BOXES)}, None),
    ({"type": "click", "target": "t", "strategy": "bottommost"}, {"t": _detection(_THREE_BOXES)}, None),
    (
        {"type": "click", "target": "t", "strategy": "nearest"},
        {"t": _detection(_THREE_BOXES)},
        Rect(0.60, 0.65, 0.1, 0.1),
    ),
    # 矩形（取中心，两种引擎都不随机）/ 显式坐标
    ({"type": "click", "rect": [0.1, 0.2, 0.3, 0.4]}, {}, None),
    ({"type": "click", "x": 0.25, "y": 0.75}, {}, None),
    # swipe 起点识别器命中 + 终点 allow_auto 退化
    ({"type": "swipe", "target": "t", "to_target": "missing"}, {"t": _detection()}, None),
    ({"type": "swipe", "target": "t", "to_x": 0.9, "to_y": 0.9}, {"t": _detection()}, None),
]


@pytest.mark.parametrize(("spec", "detections", "roi"), _PARITY_CASES)
def test_both_engines_resolve_identical_points(
    spec: dict[str, Any], detections: dict[str, Detection], roi: Rect | None
) -> None:
    action = Action.parse(spec)
    state, flow = _pair(roi)
    state.detections = dict(detections)
    flow.detections = dict(detections)

    expected = action_target.resolve_points(
        detections, flow.graph.recognizers, action, action.target, action.x, action.y
    ).points
    assert state._resolve_points(action, action.target, action.x, action.y) == expected
    assert flow._resolve_points(action, action.target, action.x, action.y) == expected


@pytest.mark.parametrize(
    "spec",
    [
        {"type": "click", "target": "t"},
        {"type": "click", "rect": [0.1, 0.2, 0.3, 0.4]},
        {"type": "click", "x": 0.25, "y": 0.75},
        {"type": "swipe", "target": "t", "to_target": "missing"},
    ],
)
def test_single_point_parity_including_allow_auto_endpoint(spec: dict[str, Any]) -> None:
    action = Action.parse(spec)
    state, flow = _pair()
    detections = {"t": _detection()}
    state.detections = dict(detections)
    flow.detections = dict(detections)

    for keyword in (False, True):
        expected = action_target.resolve_point(
            detections,
            flow.graph.recognizers,
            action,
            action.target,
            action.x,
            action.y,
            allow_auto=keyword,
        ).points[0]
        assert state._resolve_point(action, action.target, action.x, action.y, allow_auto=keyword) == expected
        assert flow._resolve_point(action, action.target, action.x, action.y, allow_auto=keyword) == expected


def test_missing_target_fails_fast_in_both_engines() -> None:
    action = Action.parse({"type": "click", "target": "missing"})
    state, flow = _pair()
    for engine in (state, flow):
        with pytest.raises(ValueError, match="当前没有命中"):
            engine._resolve_points(action, "missing", None, None)
        with pytest.raises(ValueError, match="当前没有命中"):
            engine._resolve_point(action, "missing", None, None)


def test_state_swallows_action_failure_flow_raises() -> None:
    """失败处理语义是引擎差异，必须保留：state 记事件后靠后续帧恢复，flow 交给步骤失败。"""
    state, flow = _pair()
    state.detections = {}
    flow.detections = {}

    edge = Edge(id="e1", when="", action={"type": "click", "target": "missing"})
    state._execute(edge)  # 不抛
    assert state.stats["failed"] == 1
    assert any(event["type"] == "action_failed" for event in state.trace.recent_events())

    with pytest.raises(ValueError, match="当前没有命中"):
        flow.perform({"type": "click", "target": "missing"})


def test_flow_records_selection_telemetry_state_does_not() -> None:
    action = Action.parse({"type": "click", "target": "t", "strategy": "all"})
    detections = {"t": _detection(_THREE_BOXES)}
    state, flow = _pair()
    state.detections = dict(detections)
    flow.detections = dict(detections)

    state_points = state._resolve_points(action, "t", None, None)
    flow_points = flow._resolve_points(action, "t", None, None)

    assert flow_points == state_points
    assert not hasattr(state, "_last_selection")
    assert flow._last_selection == {
        "strategy": "all",
        "candidates": len(_THREE_BOXES),
        "picked": [box.to_list() for box in _THREE_BOXES],
    }


def test_flow_random_in_rect_stays_flow_only(monkeypatch: pytest.MonkeyPatch) -> None:
    action = Action.parse({"type": "click", "rect": [0.2, 0.2, 0.4, 0.4], "random_in_rect": True})
    state, flow = _pair()

    # state 保持旧行为：忽略 random_in_rect，取矩形中心
    assert state._resolve_point(action, None, None, None) == pytest.approx((0.4, 0.4))
    # flow 在矩形内随机：把 uniform 固定成 0 → 落在左下角
    monkeypatch.setattr(random, "uniform", lambda _low, _high: 0.0)
    assert flow._resolve_point(action, None, None, None) == pytest.approx((0.2, 0.2))


def test_random_in_rect_never_leaves_the_rect() -> None:
    action = Action.parse({"type": "click", "rect": [0.2, 0.2, 0.4, 0.4], "random_in_rect": True})
    _state, flow = _pair()
    point = flow._resolve_point(action, None, None, None)
    assert 0.2 <= point[0] <= 0.6 and 0.2 <= point[1] <= 0.6
