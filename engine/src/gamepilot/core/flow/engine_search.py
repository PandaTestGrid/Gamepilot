"""`FlowEngine` 的感知与搜索范围：跑识别、按步骤切换 region/full、命中判定。

从 `flow_engine.py` 拆出（FlowEngine 保留同名薄委托，行为与原来逐字一致）。
搜索范围是**步骤的能力**：同一个模板 A 步只在录制区域找、B 步可整帧找；没写就是原区域。
"""

from __future__ import annotations

import copy
from typing import TYPE_CHECKING, Any

from ..frame import Detection, Frame, best_per_label
from ..recognizer import TemplateRecognizer, VoteFilter
from ..recognizer import perceive as _perceive

if TYPE_CHECKING:
    from .flow_engine import FlowEngine


def perceive(engine: FlowEngine, frame: Frame, search_overrides: dict[str, str] | None = None) -> dict[str, Detection]:
    """跑一遍识别。搜索范围只有两个来源：步骤写了的，或默认的原区域。

    模板不再带「默认搜索范围」——录制时不设，`graph.json` 里老数据的
    `recognizers[*].search` 也不再参与，否则界面上看不到、却还在偷偷整帧搜。
    """
    overrides = search_overrides or {}
    scopes = {label: overrides.get(label) or "region" for label in engine.graph.recognizers}
    if engine._parent is not None:
        key = (frame.index, tuple(sorted(scopes.items())))
        cached = engine._root._perception_cache.get(key)
        if cached is None:
            raw = _perceive(engine.graph.recognizers, frame, VoteFilter(1), scopes)
            cached = copy.deepcopy(raw)
            engine._root._perception_cache[key] = cached
        engine.detections = copy.deepcopy(cached)
        for label, detection in engine.detections.items():
            detection.state = "confirmed" if engine._vote.update(label, True) else "pending"
        for label in engine._vote.snapshot():
            if label not in engine.detections:
                engine._vote.update(label, False)
    else:
        engine.detections = _perceive(engine.graph.recognizers, frame, engine._vote, scopes)
        engine._perception_cache = {(frame.index, tuple(sorted(scopes.items()))): copy.deepcopy(engine.detections)}
    engine._detection_scope = dict(scopes)
    return engine.detections


def _step_search_scope(engine: FlowEngine, params: dict[str, Any]) -> str | None:
    search = str(params.get("search") or "").strip().lower()
    return search if search in ("region", "full") else None


def _step_search_labels(engine: FlowEngine, params: dict[str, Any]) -> set[str]:
    labels: set[str] = set()
    label = str(params.get("rec") or "").strip()
    if label:
        labels.add(label)
    # 条件步骤可能有两组以上标签（groups[].all）：同一个步骤共用一个搜索范围
    groups = params.get("groups")
    if isinstance(groups, list):
        for group in groups:
            if not isinstance(group, dict):
                continue
            all_of = group.get("all")
            if not isinstance(all_of, list):
                continue
            labels.update(str(item).strip() for item in all_of if item is not None and str(item).strip())
    return labels


def _step_search_overrides(engine: FlowEngine) -> dict[str, str]:
    """当前这一步声明的搜索范围（`params.search` = region / full）。

    搜索范围是**步骤的能力**：同一个模板，A 步可以只在录制区域找，B 步可以整帧找。
    没写就是原区域（引擎不读模板上的历史 `search` 字段）。
    """
    if not 0 <= engine.cursor < len(engine.steps):
        return {}
    params = engine.steps[engine.cursor].get("params")
    if not isinstance(params, dict):
        return {}
    search = engine._step_search_scope(params)
    if search is None:
        return {}
    return {item: search for item in engine._step_search_labels(params)}


def _apply_step_search(engine: FlowEngine, frame: Frame, params: dict[str, Any]) -> None:
    """进入一步时把它声明的搜索范围落到检测结果上（跨步骤同一拍也立刻生效）。

    没写不是"什么都不做"：上一步可能是 full，这一步要回到原区域，否则会拿上一步的
    整帧结果去判断本步。
    """
    labels = engine._step_search_labels(params)
    if not labels:
        return
    target = engine._step_search_scope(params) or "region"
    for label in labels:
        engine._ensure_scope(frame, label, target)


def _ensure_scope(engine: FlowEngine, frame: Frame, label: str, search: str) -> None:
    if engine._detection_scope.get(label) == search:
        return
    recognizer = engine.graph.recognizers.get(label)
    if not getattr(recognizer, "enabled", True):
        engine.detections.pop(label, None)
        engine._vote.update(label, False)
        return
    if not isinstance(recognizer, TemplateRecognizer):
        return
    hits = recognizer.detect(frame, search=search)
    if engine.graph.recognizers.get(label) is not recognizer or not recognizer.enabled:
        hits = []
    # 这里也要打包候选：否则切到「全屏」的那一拍会丢掉多目标列表，
    # 策略只能看到一个最高分，等于白配。
    best = best_per_label(hits).get(label) if hits else None
    if best is None:
        engine.detections.pop(label, None)
        engine._vote.update(label, False)
    else:
        confirmed = engine._vote.update(label, True)
        best.state = "confirmed" if confirmed else "pending"
        engine.detections[label] = best
    engine._detection_scope[label] = search


def _hit(engine: FlowEngine, label: str) -> bool:
    if not getattr(engine.graph.recognizers.get(label), "enabled", True):
        return False
    detection = engine.detections.get(label)
    return detection is not None and detection.state == "confirmed"


def _best_score_text(engine: FlowEngine, label: str) -> str:
    """失败原因补一句"当帧看到的最好成绩"：0.61 < 阈值 0.82 这类信息不用再翻识别器设置。"""
    recognizer = engine.graph.recognizers.get(label)
    error = getattr(recognizer, "last_error", None)
    if error:
        # OCR 模型没就绪这类问题，光说"超时"用户没法处理
        return f"识别器报错：{error}"
    detection = engine.detections.get(label)
    if detection is None:
        return "这一帧完全没命中"
    threshold = getattr(recognizer, "threshold", None)
    if isinstance(threshold, (int, float)):
        return f"当帧最高分 {detection.score:.2f} < 阈值 {float(threshold):.2f}"
    return f"当帧最高分 {detection.score:.2f}（未达命中条件）"


def _scores(engine: FlowEngine) -> dict[str, float]:
    return {item.label: item.score for item in engine.detections.values()}


def locate(engine: FlowEngine) -> str | None:
    """ "我现在在哪个界面"（节点的 enter 识别器全部命中）。

    步骤链自己不靠它跑，但它得能用：`record_action` 要知道手动操作归属哪个界面，
    而且两套模型是并存的（读数和画布都还在用状态图那套）。
    """
    for node in engine.graph.nodes.values():
        if node.enter and all(engine._hit(label) for label in node.enter):
            return node.id
    return None
