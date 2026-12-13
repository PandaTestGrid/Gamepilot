from __future__ import annotations

import base64

import cv2
import numpy as np
import pytest
from classify_support import FRAME_H, FRAME_W, FakeClassifier, build_service, class_result

from gamepilot.core.extensions import newclassify


def payload(boxes=None, **kwargs):
    return {
        "deviceId": "dev",
        "classifierModel": "cls",
        "boxes": boxes if boxes is not None else [{"x": 10, "y": 20, "width": 30, "height": 40}],
        **kwargs,
    }


def make(tmp_path, monkeypatch, script=None):
    fake = FakeClassifier(script or (lambda box: class_result("A")))
    service, locator, _ = build_service(tmp_path, monkeypatch, classifier=fake)
    return service, fake, locator


def test_classify_returns_input_order_index_and_contract_fields(tmp_path, monkeypatch):
    table = {10: "C", 200: "A", 300: "B"}
    service, fake, locator = make(tmp_path, monkeypatch, lambda box: class_result(table[round(box[0])], 0.9, 0.05))
    boxes = [
        {"regionId": "down", "x": 300, "y": 100, "width": 40, "height": 80},
        {"x": 10, "y": 20, "width": 30, "height": 40},
        {"regionId": "self", "x": 200.5, "y": 50, "width": 20, "height": 20},
    ]
    result = service.classify(payload(boxes))
    assert set(result) == {
        "frameId", "width", "height", "imageBase64", "detections", "ambiguous", "rejected", "timings",
    }  # fmt: skip
    assert "located" not in result and set(result["timings"]) == {"classifyMs", "totalMs"}
    assert result["detections"] == [
        {
            "label": "B",
            "confidence": 0.9,
            "regionId": "down",
            "box": {"x": 300, "y": 100, "width": 40, "height": 80},
            "source": "classifier",
            "margin": pytest.approx(0.85),
            "classIndex": 1,
            "index": 0,
        },
        {
            "label": "C",
            "confidence": 0.9,
            "regionId": "hand",  # regionId 缺省 "hand"
            "box": {"x": 10, "y": 20, "width": 30, "height": 40},
            "source": "classifier",
            "margin": pytest.approx(0.85),
            "classIndex": 2,
            "index": 1,
        },
        {
            "label": "A",
            "confidence": 0.9,
            "regionId": "self",
            "box": {"x": 200.5, "y": 50, "width": 20, "height": 20},
            "source": "classifier",
            "margin": pytest.approx(0.85),
            "classIndex": 0,
            "index": 2,
        },
    ]
    assert fake.calls[0]["boxes"] == [(300, 100, 40, 80), (10, 20, 30, 40), (200.5, 50, 20, 20)]
    assert not locator.instances and not service._pool  # 不跑定位器


def test_classify_clamps_boxes_to_the_frame_and_rejects_boxes_outside(tmp_path, monkeypatch):
    service, fake, _ = make(tmp_path, monkeypatch)
    result = service.classify(payload([{"x": -10, "y": 180, "width": 50, "height": 60}]))
    assert result["detections"][0]["box"] == {"x": 0, "y": 180, "width": 40, "height": 20}
    assert fake.calls[0]["boxes"] == [(0.0, 180.0, 40.0, 20.0)]
    far = [{"x": 10, "y": 10, "width": 5, "height": 5}, {"x": FRAME_W + 1, "y": 0, "width": 5, "height": 5}]
    with pytest.raises(ValueError, match=rf"第 2 个框超出画面范围（画面 {FRAME_W}×{FRAME_H}）"):
        service.classify(payload(far))
    with pytest.raises(ValueError, match="第 1 个框超出画面范围"):
        service.classify(payload([{"x": -30, "y": 0, "width": 30, "height": 5}]))  # 恰好贴边也算没有面积


def test_classify_filters_count_like_detect_classify(tmp_path, monkeypatch):
    table = {10: ("A", 0.95, 0.02), 20: ("B", 0.3, 0.2), 30: ("C", 0.6, 0.55)}
    service, _, _ = make(tmp_path, monkeypatch, lambda box: class_result(*table[round(box[0])]))
    boxes = [{"x": x, "y": 0, "width": 5, "height": 5} for x in (10, 20, 30)]
    result = service.classify(payload(boxes))
    assert [d["index"] for d in result["detections"]] == [0]
    assert (result["rejected"], result["ambiguous"]) == (1, 1)
    both = service.classify(payload(boxes, minConfidence=0.1, minMargin=0))
    assert [d["index"] for d in both["detections"]] == [0, 1, 2] and (both["rejected"], both["ambiguous"]) == (0, 0)


def test_classify_forwards_pad_and_crop_top(tmp_path, monkeypatch):
    service, fake, _ = make(tmp_path, monkeypatch)
    service.classify(payload(pad=0.2, cropTop=0.4))
    service.classify(payload())
    assert (fake.calls[0]["pad"], fake.calls[0]["crop_top"]) == (0.2, 0.4)
    assert (fake.calls[1]["pad"], fake.calls[1]["crop_top"]) == (None, None)


def test_classify_accepts_256_boxes_and_rejects_257(tmp_path, monkeypatch):
    service, _, _ = make(tmp_path, monkeypatch)
    one = {"x": 1, "y": 1, "width": 4, "height": 4}
    assert len(service.classify(payload([one] * 256))["detections"]) == 256
    with pytest.raises(ValueError, match="1–256"):
        service.classify(payload([one] * 257))
    with pytest.raises(ValueError, match="1–256"):
        service.classify(payload([]))


@pytest.mark.parametrize(
    ("boxes", "message"),
    [
        ("boxes", "1–256"),
        ([5], "第 1 个框字段无效"),
        ([{"x": 1, "y": 1, "width": 4}], "第 1 个框字段无效"),
        ([{"x": 1, "y": 1, "width": 4, "height": 4, "label": "A"}], "第 1 个框字段无效"),
        ([{"x": 1, "y": 1, "width": 4, "height": 4, "regionId": "elsewhere"}], "regionId 无效"),
        ([{"x": 1, "y": 1, "width": 4, "height": 4, "regionId": 5}], "regionId 无效"),
        ([{"x": True, "y": 1, "width": 4, "height": 4}], "x 必须是数字"),
        ([{"x": 1, "y": "1", "width": 4, "height": 4}], "y 必须是数字"),
        ([{"x": 1, "y": 1, "width": float("nan"), "height": 4}], "width 必须是数字"),
        ([{"x": 1, "y": float("inf"), "width": 4, "height": 4}], "y 必须是数字"),
        ([{"x": 1, "y": 1, "width": 0, "height": 4}], "大于 0"),
        ([{"x": 1, "y": 1, "width": 4, "height": -4}], "大于 0"),
        ([{"x": 1e9, "y": 1, "width": 4, "height": 4}], "x 超出范围"),
    ],
)
def test_classify_box_validation(tmp_path, monkeypatch, boxes, message):
    service, fake, _ = make(tmp_path, monkeypatch)
    with pytest.raises(ValueError, match=message):
        service.classify(payload(boxes))
    assert not fake.calls and service._display_frame is None


@pytest.mark.parametrize(
    ("change", "message"),
    [
        ({"locatorModel": "loc.pt"}, "不支持的参数"),
        ({"regions": []}, "不支持的参数"),
        ({"imgsz": 640}, "不支持的参数"),
        ({"minConfidence": 2}, "minConfidence"),
        ({"minMargin": -1}, "minMargin"),
        ({"pad": 1}, "pad"),
        ({"cropTop": 0}, "cropTop"),
        ({"frameId": ""}, "frameId"),
        ({"deviceId": 3}, "deviceId"),
        ({"classifierModel": ""}, "classifierModel"),
        ({"classifierModel": "../x" * 100}, "classifierModel"),
    ],
)
def test_classify_payload_validation(tmp_path, monkeypatch, change, message):
    service, _, _ = make(tmp_path, monkeypatch)
    with pytest.raises(ValueError, match=message):
        service.classify(payload(**change))


@pytest.mark.parametrize("missing", ["deviceId", "classifierModel", "boxes"])
def test_classify_required_keys(tmp_path, monkeypatch, missing):
    service, _, _ = make(tmp_path, monkeypatch)
    data = payload()
    del data[missing]
    with pytest.raises(ValueError, match=f"缺少参数：{missing}"):
        service.classify(data)


def test_classify_errors_for_missing_classifier_and_device(tmp_path, monkeypatch):
    service, _, holder = build_service(tmp_path, monkeypatch, classifier=None)
    with pytest.raises(ValueError, match=r"分类器不存在.*训练分类器"):
        service.classify(payload())
    holder.classifier = FakeClassifier(lambda box: class_result("A"))
    with pytest.raises(KeyError):
        service.classify(payload(deviceId="dev2"))
    assert service._lock.acquire(blocking=False)
    service._lock.release()


def test_classify_pins_the_displayed_frame_and_refreshes_it_on_fresh_capture(tmp_path, monkeypatch):
    service, fake, _ = make(tmp_path, monkeypatch)
    shown = service.capture({"deviceId": "dev"})
    expected = cv2.imdecode(np.frombuffer(base64.b64decode(shown["imageBase64"]), np.uint8), cv2.IMREAD_COLOR)
    service.sessions.sessions["dev"].last_frame[:] = 200
    pinned = service.classify(payload(frameId=shown["frameId"]))
    assert pinned["frameId"] == shown["frameId"] and np.array_equal(fake.calls[0]["frame"], expected)
    fresh = service.classify(payload())
    assert fresh["frameId"] != shown["frameId"] and np.all(fake.calls[1]["frame"] == 200)
    with pytest.raises(ValueError, match="截图已失效"):
        service.classify(payload(frameId=shown["frameId"]))
    # 新一帧成为界面展示帧，可以被后续调用固定。
    assert service.classify(payload(frameId=fresh["frameId"]))["frameId"] == fresh["frameId"]


# ---- newclassify 纯函数 -------------------------------------------------------------------------


def item(region, x, y, w, h, conf=0.9):
    return {"regionId": region, "box": {"x": x, "y": y, "width": w, "height": h}, "confidence": conf}


def test_overlap_iou_and_containment():
    a, b = item("a", 0, 0, 10, 10), item("a", 5, 0, 10, 10)
    iou, contained = newclassify.overlap(a, b)
    assert iou == pytest.approx(50 / 150) and contained == pytest.approx(0.5)
    assert newclassify.overlap(a, item("a", 20, 20, 5, 5)) == (0.0, 0.0)
    big, small = item("a", 0, 0, 100, 100), item("a", 10, 10, 10, 10)
    assert newclassify.overlap(big, small) == (pytest.approx(0.01), 1.0)


def test_merge_located_priority_and_ordering():
    located = [
        item("hand", 50, 0, 10, 10, 0.6),
        item("hand", 0, 0, 10, 10, 0.9),
        item("hand", 1, 0, 10, 10, 0.7),  # 与 (0,0) 同区域 IoU 高 → NMS 丢弃（置信度低者）
        item("self", 0, 0, 10, 10, 0.99),  # 与 hand 的 (0,0) 重合 → 靠前区域优先，丢弃
        item("self", 52, 1, 6, 6, 0.99),  # 几乎被 hand 的 (50,0) 框包含 → 丢弃
        item("self", 100, 0, 10, 10, 0.5),
    ]
    merged = newclassify.merge_located(located, 0.5)
    assert [(m["regionId"], m["box"]["x"]) for m in merged] == [("hand", 0), ("hand", 50), ("self", 100)]
    assert newclassify.merge_located([], 0.5) == []


def test_merge_located_keeps_same_region_neighbours_that_barely_touch():
    merged = newclassify.merge_located([item("hand", 0, 0, 10, 10), item("hand", 9, 0, 10, 10)], 0.5)
    assert len(merged) == 2  # 同区域内只按 IoU 判断，不用「被包含」规则，扇形手牌不会被误杀


@pytest.mark.parametrize(
    ("box", "expected"),
    [
        ((10, 10, 20, 20), (10, 10, 20, 20)),
        ((-5, -5, 20, 20), (0, 0, 15, 15)),
        ((190, 90, 50, 50), (190, 90, 10, 10)),
        ((200, 0, 10, 10), None),
        ((0, 100, 10, 10), None),
        ((-20, -20, 20, 20), None),
    ],
)
def test_clamp_box(box, expected):
    assert newclassify.clamp_box(box, 200, 100) == expected


def test_default_thresholds():
    parsed = newclassify.parse_detect_classify({"deviceId": "d", "locatorModel": "l", "classifierModel": "c"})
    assert (parsed.locator_confidence, parsed.iou, parsed.imgsz) == (0.25, 0.5, 640)
    assert parsed.thresholds == newclassify.Thresholds(0.5, 0.1, None, None)
    assert parsed.rois == [("hand", 0.0, 0.0, 1.0, 1.0)] and parsed.frame_id is None
