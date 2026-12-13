"""检测结果的显示字段：AI 多目标要逐框带模型类别名。

投屏上同一个识别器可能命中几十个格子（消消乐棋盘），引擎按 label 合并成一条
Detection；显示层需要知道每个候选框各自的模型类别（小绿蛙/小蓝马…），否则只能画
识别器名 + #N。这里钉住 candidates / candidateClasses / candidateScores 的对齐关系；
判定/点击仍只看 label/rect。
"""

from __future__ import annotations

from gamepilot.core.frame import Detection, best_per_label
from gamepilot.core.geometry import Rect


def test_candidate_classes_align_with_reading_order() -> None:
    # 右边分低、左边分高：阅读顺序按左→右排，类别也要跟着重排
    right = Detection("AI 1", Rect(0.5, 0.1, 0.1, 0.1), score=0.8, det_class="小蓝马")
    left = Detection("AI 1", Rect(0.1, 0.1, 0.1, 0.1), score=0.9, det_class="小绿蛙")

    primary = best_per_label([right, left])["AI 1"]
    payload = primary.to_dict()

    assert payload["class"] == "小绿蛙", "主框的类别来自最高分命中"
    assert payload["candidates"] == [left.rect.to_list(), right.rect.to_list()]
    assert payload["candidateClasses"] == ["小绿蛙", "小蓝马"], "类别顺序必须和 candidates 一致"
    assert payload["candidateScores"] == [0.9, 0.8]


def test_single_yolo_detection_carries_class() -> None:
    payload = Detection("AI 1", Rect(0.1, 0.1, 0.2, 0.2), score=0.9, det_class="小黄鸡").to_dict()
    assert payload["class"] == "小黄鸡"
    assert "candidateClasses" not in payload, "单目标不需要逐框类别数组"


def test_template_detections_keep_old_payload() -> None:
    payload = Detection("模板", Rect(0.1, 0.1, 0.2, 0.2), score=0.9).to_dict()
    assert "class" not in payload
    assert "candidates" not in payload
    assert "candidateClasses" not in payload
