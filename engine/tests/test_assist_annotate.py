"""数据标注辅助标注（assist.annotate）与运行时 AI 识别分离的契约。

钉住三件事：
1. 辅助标注只走 YOLO_ASSIST_POOL，绝不调用 YOLO_MANAGER（运行时识别）；
2. targetId 原样回传，前端据此确认结果对应哪一帧；
3. 没有示例时直接报错，不会退回整图或运行时模型。
"""

from __future__ import annotations

import base64
from unittest.mock import Mock

import cv2
import numpy as np
import pytest

from gamepilot.core.yolo import yolo
from gamepilot.sessions import assist_annotate


def _data_url(width: int = 32, height: int = 24) -> str:
    image = np.zeros((height, width, 3), dtype=np.uint8)
    ok, buffer = cv2.imencode(".png", image)
    assert ok
    return "data:image/png;base64," + base64.b64encode(buffer.tobytes()).decode("ascii")


@pytest.fixture()
def fake_pool(monkeypatch: pytest.MonkeyPatch):
    manager = Mock()
    manager.preview.return_value = ([{"class": "enemy", "conf": 0.9, "bbox": [1, 1, 5, 5]}], 2.0, 10.0)
    manager.device = "cpu"

    class _Lease:
        def __enter__(self):
            return manager

        def __exit__(self, *_exc):
            return False

    pool = Mock()
    pool.validate_model.return_value = ("yoloe-a.pt", ("sig",))
    pool.lease.return_value = _Lease()
    monkeypatch.setattr(assist_annotate, "YOLO_ASSIST_POOL", pool)
    runtime = Mock(side_effect=AssertionError("运行时 YOLO_MANAGER 不能被辅助标注调用"))
    monkeypatch.setattr(yolo, "YOLO_MANAGER", runtime)
    return pool, manager, runtime


def test_annotate_uses_assist_pool_only(fake_pool) -> None:
    pool, manager, runtime = fake_pool
    reply = assist_annotate.annotate_frame(
        model="yoloe-a.pt",
        target_image=_data_url(),
        target_id="t-1",
        examples=[{"rect": [0.1, 0.1, 0.2, 0.2], "label": "enemy", "image": _example_url(0)}],
    )
    pool.lease.assert_called_once_with("yoloe-a.pt")
    runtime.assert_not_called()
    assert reply["targetId"] == "t-1"
    assert reply["width"] == 32 and reply["height"] == 24
    assert [det["class"] for det in reply["dets"]] == ["enemy"]
    assert manager.preview.call_count == 1


def test_annotate_requires_examples(fake_pool) -> None:
    _pool, manager, _runtime = fake_pool
    with pytest.raises(RuntimeError, match="先框一个示例"):
        assist_annotate.annotate_frame(
            model="yoloe-a.pt",
            target_image=_data_url(),
            target_id="t-2",
            examples=[{"rect": "bad", "label": "x"}],
        )
    manager.preview.assert_not_called()


def test_annotate_rejects_bad_target_image(fake_pool) -> None:
    with pytest.raises(ValueError, match="无法解码"):
        assist_annotate.annotate_frame(
            model="yoloe-a.pt",
            target_image="data:image/png;base64,garbage",
            target_id="t-3",
            examples=[{"rect": [0, 0, 0.5, 0.5], "label": "x"}],
        )


def _example_url(value: int) -> str:
    image = np.full((8, 8, 3), value, dtype=np.uint8)
    ok, buffer = cv2.imencode(".png", image)
    assert ok
    return "data:image/png;base64," + base64.b64encode(buffer.tobytes()).decode("ascii")


def test_example_reference_is_content_addressed(tmp_path) -> None:
    """同一示例位换了图，参考图文件名必须变（否则会误用旧视觉向量）。"""
    model = "content-addressed.pt"
    first = assist_annotate._prepare_examples(
        [{"rect": [0.1, 0.1, 0.5, 0.5], "label": "a", "image": _example_url(0)}], model, str(tmp_path)
    )
    second = assist_annotate._prepare_examples(
        [{"rect": [0.1, 0.1, 0.5, 0.5], "label": "a", "image": _example_url(255)}], model, str(tmp_path)
    )
    assert first[0]["path"] != second[0]["path"]


def test_example_without_image_reuses_cached_reference(tmp_path) -> None:
    """数据标注实时检测：示例图没变时前端不再上传，引擎复用上次落盘的图。"""
    model = "reuse-cache.pt"
    rect = [0.2, 0.2, 0.4, 0.4]
    first = assist_annotate._prepare_examples(
        [{"rect": rect, "label": "enemy", "image": _example_url(7)}], model, str(tmp_path)
    )
    again = assist_annotate._prepare_examples([{"rect": rect, "label": "enemy"}], model, str(tmp_path))
    assert again[0]["path"] == first[0]["path"]


def test_example_without_image_and_no_cache_fails_loudly(tmp_path) -> None:
    """没有图又没有缓存时必须报错，不能退回目标帧（否则示例框内容会错配到整帧）。"""
    with pytest.raises(RuntimeError, match="示例参考图缺失"):
        assist_annotate._prepare_examples(
            [{"rect": [0.3, 0.3, 0.6, 0.6], "label": "never-seen"}], "missing-cache.pt", str(tmp_path)
        )


def test_example_reference_path_is_position_independent(tmp_path) -> None:
    """同一张示例图落在列表里的位置不同，也必须落成同一个路径。

    预热和正式标注会各自裁剪示例、挑到不同下标；路径一旦带下标，worker 配置 key
    就不命中，每次开始检测都要重建一遍视觉向量（几秒）。
    """
    model = "stable-path.pt"
    image = _example_url(9)
    other = _example_url(12)
    alone = assist_annotate._prepare_examples(
        [{"rect": [0.1, 0.1, 0.2, 0.2], "label": "a", "image": image}], model, str(tmp_path)
    )
    shifted = assist_annotate._prepare_examples(
        [
            {"rect": [0.5, 0.5, 0.2, 0.2], "label": "b", "image": other},
            {"rect": [0.1, 0.1, 0.2, 0.2], "label": "a", "image": image},
        ],
        model,
        str(tmp_path),
    )
    assert alone[0]["path"] == shifted[1]["path"]


def test_examples_are_capped_per_label(tmp_path) -> None:
    """每个类别最多用少量示例：worker 逐个重建视觉向量，示例上千个时启动要几十秒。"""
    model = "capped.pt"
    examples = [
        {"rect": [0.1, 0.1, 0.2, 0.2], "label": "enemy", "image": _example_url(index % 8)}
        for index in range(40)
    ]
    prepared = assist_annotate._prepare_examples(examples, model, str(tmp_path))
    assert len(prepared) == assist_annotate.MAX_EXAMPLES_PER_LABEL


def test_examples_are_capped_per_label_independently(tmp_path) -> None:
    """裁剪按类别各自计数：一个类别示例再多，也不能挤掉另一个类别的示例。"""
    model = "capped-labels.pt"
    examples = [
        {"rect": [0.1, 0.1, 0.2, 0.2], "label": label, "image": _example_url(offset + index % 8)}
        for offset, label in enumerate(("enemy", "friend"))
        for index in range(20)
    ]
    prepared = assist_annotate._prepare_examples(examples, model, str(tmp_path))
    labels = [item["label"] for item in prepared]
    assert labels.count("enemy") == assist_annotate.MAX_EXAMPLES_PER_LABEL
    assert labels.count("friend") == assist_annotate.MAX_EXAMPLES_PER_LABEL

