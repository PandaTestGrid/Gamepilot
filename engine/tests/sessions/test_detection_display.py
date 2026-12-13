"""投屏识别结果显示消抖：空判定在保持窗口内不闪烁，超过窗口才清空。

背景：yolo 异步结果过期、投票重置、预览让路、执行线程被动作挡住时，某一拍
`engine.detections` 会短暂为空。若把它原样推给界面，投屏上的识别框/素材区读数
会反复闪。这里只改「显示给界面的列表」，判定/点击仍读实时结果。
"""

from __future__ import annotations

from types import SimpleNamespace
from typing import Any

from gamepilot.sessions.display_detections import DetectionDisplayHold


class FakeEngine:
    def __init__(self, labels: dict[str, bool]) -> None:
        self.graph = SimpleNamespace(
            recognizers={
                label: SimpleNamespace(enabled=enabled) for label, enabled in labels.items()
            }
        )


def _det(label: str = "a", score: float = 0.9) -> dict[str, Any]:
    return {"label": label, "score": score, "state": "confirmed"}


def test_empty_frames_are_held_then_dropped_after_window() -> None:
    now = [100.0]
    hold = DetectionDisplayHold(hold_s=1.2, clock=lambda: now[0])
    engine = FakeEngine({"a": True})
    dets = [_det()]

    assert hold.update(engine, dets) == dets
    now[0] += 0.5
    assert hold.update(engine, []) == dets, "窗口内空判定沿用上一次结果"
    now[0] += 0.69  # 距最后一次非空 1.19s，仍在窗口内
    assert hold.update(engine, []) == dets
    now[0] += 0.02  # 1.21s 超过窗口
    assert hold.update(engine, []) == [], "超过保持窗口必须清空，不能永久显示旧框"


def test_hold_window_is_not_extended_by_empty_frames() -> None:
    now = [100.0]
    hold = DetectionDisplayHold(hold_s=1.0, clock=lambda: now[0])
    engine = FakeEngine({"a": True})
    hold.update(engine, [_det()])

    # 空帧反复查询不能续期，否则目标丢了也会一直显示
    for _ in range(9):
        now[0] += 0.11
        hold.update(engine, [])
    now[0] += 0.2
    assert hold.update(engine, []) == []


def test_new_detections_replace_hold_immediately() -> None:
    now = [100.0]
    hold = DetectionDisplayHold(hold_s=1.2, clock=lambda: now[0])
    engine = FakeEngine({"a": True})
    hold.update(engine, [_det(score=0.9)])
    now[0] += 0.1
    fresh = [_det(score=0.4)]
    assert hold.update(engine, fresh) == fresh
    assert hold.update(engine, []) == fresh, "保持的是最新一帧，不是第一次"


def test_engine_change_never_reuses_old_boxes() -> None:
    now = [100.0]
    hold = DetectionDisplayHold(hold_s=1.2, clock=lambda: now[0])
    first = FakeEngine({"a": True})
    second = FakeEngine({"a": True})
    hold.update(first, [_det()])
    now[0] += 0.1
    assert hold.update(second, []) == [], "换执行引擎（切工作流/重载）不能沿用旧框"


def test_disabled_or_removed_labels_are_not_held() -> None:
    now = [100.0]
    hold = DetectionDisplayHold(hold_s=1.2, clock=lambda: now[0])
    engine = FakeEngine({"a": True, "b": True})
    a = _det("a")
    b = _det("b")
    hold.update(engine, [a, b])
    now[0] += 0.1
    # 停用 a：保持期里必须立刻剔除，不能留幽灵框
    engine.graph.recognizers["a"].enabled = False
    assert hold.update(engine, []) == [b]
    # 删掉 b：全部失效时清空
    del engine.graph.recognizers["b"]
    assert hold.update(engine, []) == []


def test_confirmed_does_not_flash_pending_while_result_is_fresh() -> None:
    now = [100.0]
    hold = DetectionDisplayHold(hold_s=1.2, clock=lambda: now[0])
    engine = FakeEngine({"a": True})
    hold.update(engine, [{"label": "a", "score": 0.9, "state": "confirmed"}])
    now[0] += 0.1
    out = hold.update(engine, [{"label": "a", "score": 0.8, "state": "pending"}])
    assert out[0]["state"] == "confirmed", "已确认目标不能因一帧待确认而掉色"
    assert out[0]["score"] == 0.8, "分数/框仍用最新结果"


def test_partial_miss_holds_only_the_missing_label() -> None:
    now = [100.0]
    hold = DetectionDisplayHold(hold_s=1.2, clock=lambda: now[0])
    engine = FakeEngine({"a": True, "b": True})
    a = _det("a")
    b = _det("b")
    hold.update(engine, [a, b])
    now[0] += 0.1
    shown = hold.update(engine, [a])
    assert [item["label"] for item in shown] == ["a", "b"], "只缺 b 时保持 b，不牵连 a"


def test_zero_hold_disables_smoothing() -> None:
    now = [100.0]
    hold = DetectionDisplayHold(hold_s=0.0, clock=lambda: now[0])
    engine = FakeEngine({"a": True})
    hold.update(engine, [_det()])
    assert hold.update(engine, []) == []
