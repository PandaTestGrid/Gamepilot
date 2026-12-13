"""投屏识别结果的显示保持（消抖），只影响界面叠加与读数，不参与任何决策。

引擎的每帧判定会短暂为空：yolo 异步结果过期（慢 CPU / 节流）、投票被重置、
预览/试跑让路、执行线程被动作挡住导致 snapshot 超过 0.5s。把这些空帧直接推给
界面，投屏上的识别框和素材区读数就会「反复闪」。

这里在**显示层**做两件事：
1. 最近一次非空判定在 `hold_s` 内继续复用，超过才清空（真正丢失才消失）；
2. 已确认的目标不会因为新鲜结果的一帧「待确认」而掉色（避免稳定/待确认来回跳）。

判定/点击仍用 `engine.detections` 的实时结果，不受影响。
"""

from __future__ import annotations

import threading
import time
from collections.abc import Callable
from typing import Any

#: 空判定最多保持多久再清空（秒）。覆盖一次慢推理/动作停顿，又不至于长时间显示旧框。
DETECTION_DISPLAY_HOLD_S = 1.2


class DetectionDisplayHold:
    """按识别器标签保持最近一次显示结果（按引擎实例隔离）。

    采集线程和执行线程都会调用 `update`，内部用锁保护；临界区只有几十个字典操作。
    """

    def __init__(
        self,
        hold_s: float = DETECTION_DISPLAY_HOLD_S,
        *,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._hold_s = max(0.0, float(hold_s))
        self._clock = clock
        self._lock = threading.Lock()
        self._engine: Any = None
        #: label → (显示的判定, 最后一次真实命中的时刻)
        self._by_label: dict[str, tuple[dict[str, Any], float]] = {}

    def clear(self) -> None:
        with self._lock:
            self._engine = None
            self._by_label.clear()

    def update(self, engine: Any, detections: list[dict[str, Any]]) -> list[dict[str, Any]]:
        """喂当前拍的真实判定，返回这一帧要显示给界面的列表（可能沿用上一次）。"""
        with self._lock:
            if engine is not self._engine:
                self._engine = engine
                self._by_label.clear()
            live = self._live_labels(engine)
            if self._hold_s <= 0:
                return self._filter(detections, live)

            now = self._clock()
            shown: list[dict[str, Any]] = []
            seen: set[str] = set()
            for detection in detections:
                label = str(detection.get("label") or "")
                seen.add(label)
                previous = self._by_label.get(label)
                display = detection
                # 显示层迟滞：已确认的目标不因一帧「待确认」掉色（投票在空帧/让路后重计）。
                if (
                    previous is not None
                    and previous[0].get("state") == "confirmed"
                    and detection.get("state") == "pending"
                ):
                    display = {**detection, "state": "confirmed"}
                self._by_label[label] = (display, now)
                shown.append(display)

            for label, (detection, seen_at) in list(self._by_label.items()):
                if label in seen:
                    continue
                if (live is not None and label not in live) or now - seen_at > self._hold_s:
                    self._by_label.pop(label, None)
                    continue
                shown.append(detection)

            return self._filter(shown, live)

    def _filter(self, items: list[dict[str, Any]], live: set[str] | None) -> list[dict[str, Any]]:
        if live is None:
            return list(items)
        return [item for item in items if str(item.get("label") or "") in live]

    def _live_labels(self, engine: Any) -> set[str] | None:
        """当前执行图里仍启用的识别器标签；拿不到图时返回 None（不做过滤）。"""
        graph = getattr(engine, "graph", None)
        recognizers = getattr(graph, "recognizers", None)
        if not isinstance(recognizers, dict):
            return None
        return {
            str(label) for label, recognizer in recognizers.items() if getattr(recognizer, "enabled", True)
        }
