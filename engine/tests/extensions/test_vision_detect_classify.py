from __future__ import annotations

import base64
import threading

import cv2
import numpy as np
import pytest
from classify_support import FRAME_H, FRAME_W, FakeClassifier, build_service, class_result, raw, request

from gamepilot.core.classifier import classifier_runtime
from gamepilot.core.extensions import newvision

HAND = {"id": "hand", "x": 0.25, "y": 0.5, "width": 0.5, "height": 0.5}  # 像素 (100,100)–(300,200)


def by_x(table):
    """按框左边 x 取分类结果；table: {x: (label, p1, p2)}。"""
    return lambda box: class_result(*table[round(box[0])])


def two_cards(call, shape):
    # 裁片坐标：区域原点是 (100,100)，所以整帧坐标 x = 110 / 160，y = 105。故意乱序返回。
    return [raw("目标", 0.8, 60, 5, 100, 95), raw("目标", 0.9, 10, 5, 50, 95)]


def test_happy_path_maps_boxes_to_full_frame_and_returns_contract_shape(tmp_path, monkeypatch):
    fake = FakeClassifier(by_x({110: ("A", 0.97, 0.01), 160: ("B", 0.88, 0.05)}))
    service, locator, _ = build_service(tmp_path, monkeypatch, two_cards, classifier=fake)
    result = service.detect_classify(request())
    assert set(result) == {
        "frameId", "width", "height", "imageBase64", "detections", "ambiguous", "rejected", "located", "timings", "turnClock",
    }  # fmt: skip
    assert (result["width"], result["height"]) == (FRAME_W, FRAME_H) and result["imageBase64"]
    assert result["detections"] == [
        {
            "label": "A",
            "confidence": 0.97,
            "regionId": "hand",
            "box": {"x": 110, "y": 105, "width": 40, "height": 90},
            "source": "locator+classifier",
            "locatorConfidence": 0.9,
            "margin": pytest.approx(0.96),
            "classIndex": 0,
        },
        {
            "label": "B",
            "confidence": 0.88,
            "regionId": "hand",
            "box": {"x": 160, "y": 105, "width": 40, "height": 90},
            "source": "locator+classifier",
            "locatorConfidence": 0.8,
            "margin": pytest.approx(0.83),
            "classIndex": 1,
        },
    ]  # 按 x 升序；confidence 是分类器 top1，不乘定位器置信度
    assert (result["ambiguous"], result["rejected"], result["located"]) == (0, 0, 2)
    assert set(result["timings"]) == {"locateMs", "classifyMs", "totalMs"}
    assert all(isinstance(v, float) and v >= 0 for v in result["timings"].values())
    # 分类器拿到的是整帧像素框（不是区域内坐标），并且从同一帧裁。
    (call,) = fake.calls
    assert call["boxes"] == [(110, 105, 40, 90), (160, 105, 40, 90)] and call["frame"].shape == (FRAME_H, FRAME_W, 3)
    assert call["pad"] is None and call["crop_top"] is None
    (model,) = locator.instances
    assert model.calls[0]["shape"] == (100, 200, 3)
    assert (model.calls[0]["conf"], model.calls[0]["iou"], model.calls[0]["imgsz"]) == (0.25, 0.5, 320)  # 区域占半帧：推理边长按整帧比例缩小
    assert result["frameId"] == service.capture({"deviceId": "dev"})["frameId"]


def test_locator_parameters_are_forwarded(tmp_path, monkeypatch):
    fake = FakeClassifier(lambda box: class_result("A"))
    service, locator, _ = build_service(tmp_path, monkeypatch, two_cards, classifier=fake)
    service.detect_classify(request(imgsz=960, iou=0.3, locatorConfidence=0.6, pad=0.1, cropTop=0.5))
    call = locator.instances[0].calls[0]
    assert (call["conf"], call["iou"], call["imgsz"]) == (0.6, 0.3, 480)
    assert fake.calls[0]["pad"] == 0.1 and fake.calls[0]["crop_top"] == 0.5


def test_locator_confidence_floor_drops_weak_boxes(tmp_path, monkeypatch):
    script = lambda call, shape: [raw("目标", 0.2, 10, 5, 50, 95), raw("目标", 0.7, 60, 5, 100, 95)]  # noqa: E731
    fake = FakeClassifier(lambda box: class_result("A"))
    service, _, _ = build_service(tmp_path, monkeypatch, script, classifier=fake)
    result = service.detect_classify(request(locatorConfidence=0.5))
    assert [d["box"]["x"] for d in result["detections"]] == [160] and result["located"] == 1


def test_confidence_and_margin_filters_count_rejected_and_ambiguous_separately(tmp_path, monkeypatch):
    def script(call, shape):
        return [raw("目标", 0.9, 10 + 50 * i, 5, 50 + 50 * i, 95) for i in range(4)]

    table = {
        110: ("A", 0.95, 0.02),  # 保留
        160: ("B", 0.40, 0.30),  # top1 < minConfidence → rejected（即使 margin 也不够，只计一次）
        210: ("C", 0.60, 0.55),  # 置信度够、margin 0.05 < 0.1 → ambiguous
        260: ("A", 0.50, 0.10),  # 恰好等于 minConfidence，margin 0.4 → 保留（边界含等号）
    }
    service, _, _ = build_service(tmp_path, monkeypatch, script, classifier=FakeClassifier(by_x(table)))
    result = service.detect_classify(request())
    assert [d["label"] for d in result["detections"]] == ["A", "A"]
    assert (result["rejected"], result["ambiguous"], result["located"]) == (1, 1, 4)
    assert len(result["detections"]) + result["rejected"] + result["ambiguous"] == result["located"]
    # minMargin = 0 关闭 margin 过滤；minConfidence 可调。
    loose = service.detect_classify(request(minMargin=0, minConfidence=0.3))
    assert [d["box"]["x"] for d in loose["detections"]] == [110, 160, 210, 260]
    assert (loose["rejected"], loose["ambiguous"]) == (0, 0)
    strict = service.detect_classify(request(minConfidence=0.9))
    assert [d["box"]["x"] for d in strict["detections"]] == [110] and strict["rejected"] == 3


def test_regions_dedupe_by_priority_and_order_by_region_then_x(tmp_path, monkeypatch):
    regions = [
        {"id": "hand", "x": 0.0, "y": 0.5, "width": 0.5, "height": 0.5},  # (0,100)–(200,200)
        {"id": "self", "x": 0.25, "y": 0.5, "width": 0.5, "height": 0.5},  # (100,100)–(300,200)，与 hand 重叠 100–200
    ]

    def script(call, shape):
        if call == 0:  # hand：整帧 x=20..60 与 x=120..160
            return [raw("目标", 0.9, 120, 10, 160, 90), raw("目标", 0.9, 20, 10, 60, 90)]
        # self：整帧 x=120..160（与 hand 的第二个框完全重合 → 丢弃）、x=125..165（IoU 高 → 丢弃）、x=220..260（保留）
        return [
            raw("目标", 0.99, 20, 10, 60, 90),
            raw("目标", 0.99, 25, 10, 65, 90),
            raw("目标", 0.5, 120, 10, 160, 90),
        ]

    fake = FakeClassifier(lambda box: class_result("A"))
    service, _, _ = build_service(tmp_path, monkeypatch, script, classifier=fake)
    result = service.detect_classify(request(regions=regions))
    assert [(d["regionId"], d["box"]["x"]) for d in result["detections"]] == [
        ("hand", 20),
        ("hand", 120),
        ("self", 220),
    ]
    assert result["located"] == 3
    assert len(fake.calls) == 1 and len(fake.calls[0]["boxes"]) == 3  # 去重后一次批量分类


def test_in_region_class_agnostic_nms_for_multiclass_detectors(tmp_path, monkeypatch):
    def script(call, shape):
        return [
            raw("A", 0.6, 10, 5, 50, 95),
            raw("K", 0.9, 12, 5, 52, 95),  # 同一目标被标成另一类：只留置信度高的
            raw("A", 0.8, 100, 5, 140, 95),
        ]

    service, _, _ = build_service(tmp_path, monkeypatch, script, classifier=FakeClassifier(lambda b: class_result("A")))
    result = service.detect_classify(request(locatorModel="cards.pt"))  # 任意固定模型都可当定位器
    assert [(d["box"]["x"], d["locatorConfidence"]) for d in result["detections"]] == [(112, 0.9), (200, 0.8)]


def test_overlapping_cards_below_iou_threshold_are_both_kept(tmp_path, monkeypatch):
    # 手牌是叠成扇形的：相邻框只盖住每张牌露出来的那一块，重叠很少，不能被去重误杀。
    def script(call, shape):
        return [raw("目标", 0.9, 10, 5, 50, 95), raw("目标", 0.9, 45, 5, 85, 95)]

    service, _, _ = build_service(tmp_path, monkeypatch, script, classifier=FakeClassifier(lambda b: class_result("A")))
    assert len(service.detect_classify(request())["detections"]) == 2


def test_regions_default_to_the_whole_frame(tmp_path, monkeypatch):
    service, locator, _ = build_service(tmp_path, monkeypatch, classifier=FakeClassifier(lambda b: class_result("A")))
    payload = request()
    del payload["regions"]
    result = service.detect_classify(payload)
    assert locator.instances[0].calls[0]["shape"] == (FRAME_H, FRAME_W, 3) and result["detections"] == []
    assert result["located"] == 0 and result["ambiguous"] == 0 and result["rejected"] == 0


def test_more_than_one_batch_is_chunked_to_256(tmp_path, monkeypatch):
    def script(call, shape):  # 100×… 的区域里排 300 个互不重叠的 8×8 小框
        return [raw("目标", 0.9, 8 * (i % 25), 8 * (i // 25), 8 * (i % 25) + 6, 8 * (i // 25) + 6) for i in range(300)]

    regions = [{"id": "hand", "x": 0.0, "y": 0.0, "width": 1.0, "height": 1.0}]
    fake = FakeClassifier(lambda box: class_result("A"))
    service, _, _ = build_service(tmp_path, monkeypatch, script, classifier=fake)
    result = service.detect_classify(request(regions=regions))
    assert [len(c["boxes"]) for c in fake.calls] == [256, 44] and len(result["detections"]) == 300


def test_frame_id_pins_the_displayed_jpeg_not_the_newest_capture(tmp_path, monkeypatch):
    fake = FakeClassifier(lambda box: class_result("A"))
    service, locator, _ = build_service(tmp_path, monkeypatch, two_cards, classifier=fake)
    shown = service.capture({"deviceId": "dev"})
    expected = cv2.imdecode(np.frombuffer(base64.b64decode(shown["imageBase64"]), np.uint8), cv2.IMREAD_COLOR)
    service.sessions.sessions["dev"].last_frame[:] = 255  # 设备画面已经变了
    original_frame = service._frame
    monkeypatch.setattr(service, "_frame", lambda *a: pytest.fail("固定帧不能再抓取最新画面"))
    result = service.detect_classify(request(frameId=shown["frameId"]))
    assert result["frameId"] == shown["frameId"] and result["imageBase64"] == shown["imageBase64"]
    assert np.array_equal(fake.calls[0]["frame"], expected)
    assert locator.instances[0].calls[0]["shape"] == (100, 200, 3)
    service.detect_classify(request(frameId=shown["frameId"], minConfidence=0.9))  # 可重复使用同一帧
    monkeypatch.setattr(service, "_frame", original_frame)
    fresh = service.detect_classify(request())
    assert fresh["frameId"] != shown["frameId"]
    with pytest.raises(ValueError, match="截图已失效"):  # 被新一帧顶掉后旧帧失效
        service.detect_classify(request(frameId=shown["frameId"]))


def test_unknown_or_foreign_frame_id_never_falls_back(tmp_path, monkeypatch):
    service, _, _ = build_service(tmp_path, monkeypatch, classifier=FakeClassifier(lambda b: class_result("A")))
    with pytest.raises(ValueError, match="截图已失效"):
        service.detect_classify(request(frameId="missing"))
    shown = service.capture({"deviceId": "dev"})
    with pytest.raises(ValueError, match="截图已失效"):
        service.detect_classify(request(deviceId="foreign", frameId=shown["frameId"]))
    assert service._display_frame[1] == shown["frameId"]


@pytest.mark.parametrize("frame_id", [None, 123, "", "x" * 129])
def test_frame_id_validation(tmp_path, monkeypatch, frame_id):
    service, _, _ = build_service(tmp_path, monkeypatch, classifier=FakeClassifier(lambda b: class_result("A")))
    with pytest.raises(ValueError, match="frameId"):
        service.detect_classify(request(frameId=frame_id))


@pytest.mark.parametrize("locator", ["../loc.pt", "..\\loc.pt", "C:/loc.pt", "https://x/loc.pt", "", "loc.pt/.."])
def test_locator_name_cannot_traverse_paths(tmp_path, monkeypatch, locator):
    service, _, _ = build_service(tmp_path, monkeypatch, classifier=FakeClassifier(lambda b: class_result("A")))
    with pytest.raises(ValueError, match=r"定位器|locatorModel"):
        service.detect_classify(request(locatorModel=locator))
    assert not service._pool


def test_locator_errors_are_actionable_chinese(tmp_path, monkeypatch):
    service, _, _ = build_service(tmp_path, monkeypatch, classifier=FakeClassifier(lambda b: class_result("A")))
    with pytest.raises(ValueError, match=r"定位器模型不存在：ghost.pt.*训练定位器"):
        service.detect_classify(request(locatorModel="ghost.pt"))
    with pytest.raises(ValueError, match=r"prompt.pt 不是已登记的固定类别检测模型，不能用作定位器"):
        service.detect_classify(request(locatorModel="prompt.pt"))
    assert not service._pool


def test_missing_classifier_fails_before_capturing_or_loading_a_locator(tmp_path, monkeypatch):
    service, locator, _ = build_service(tmp_path, monkeypatch, classifier=None)
    with pytest.raises(ValueError, match=r"分类器不存在.*训练分类器"):
        service.detect_classify(request())
    assert not locator.instances and not service._pool and service._display_frame is None
    assert service._lock.acquire(blocking=False)  # 失败后锁已释放
    service._lock.release()


@pytest.mark.parametrize(
    ("change", "message"),
    [
        ({"path": "C:/secret"}, "不支持的参数"),
        ({"model": "x"}, "不支持的参数"),
        ({"imgsz": 777}, "imgsz"),
        ({"imgsz": True}, "imgsz"),
        ({"imgsz": 640.0}, "imgsz"),
        ({"minConfidence": 1.5}, "minConfidence"),
        ({"minConfidence": -0.1}, "minConfidence"),
        ({"minConfidence": True}, "minConfidence"),
        ({"minConfidence": "0.5"}, "minConfidence"),
        ({"minConfidence": float("nan")}, "minConfidence"),
        ({"minMargin": 2}, "minMargin"),
        ({"pad": 0.31}, "pad"),
        ({"cropTop": 0.05}, "cropTop"),
        ({"cropTop": 1.01}, "cropTop"),
        ({"iou": 0.95}, "iou"),
        ({"locatorConfidence": -1}, "locatorConfidence"),
        ({"regions": []}, "区域参数无效"),
        ({"regions": [{"id": "hand", "x": 0.5, "y": 0, "width": 0.7, "height": 1}]}, "区域参数无效"),
        ({"regions": [HAND, HAND]}, "区域参数无效"),
        ({"regions": [{"id": "nope", "x": 0, "y": 0, "width": 1, "height": 1}]}, "区域参数无效"),
        ({"regions": "hand"}, "区域参数无效"),
        ({"classifierModel": ""}, "classifierModel"),
        ({"locatorModel": 5}, "locatorModel"),
        ({"deviceId": ""}, "deviceId"),
    ],
)
def test_payload_validation(tmp_path, monkeypatch, change, message):
    service, _, _ = build_service(tmp_path, monkeypatch, classifier=FakeClassifier(lambda b: class_result("A")))
    with pytest.raises(ValueError, match=message):
        service.detect_classify(request(**change))
    assert not service._pool and service._display_frame is None


@pytest.mark.parametrize("missing", ["deviceId", "locatorModel", "classifierModel"])
def test_required_keys(tmp_path, monkeypatch, missing):
    service, _, _ = build_service(tmp_path, monkeypatch, classifier=FakeClassifier(lambda b: class_result("A")))
    payload = request()
    del payload[missing]
    with pytest.raises(ValueError, match=f"缺少参数：{missing}"):
        service.detect_classify(payload)


def test_unknown_device_is_rejected(tmp_path, monkeypatch):
    service, _, _ = build_service(tmp_path, monkeypatch, classifier=FakeClassifier(lambda b: class_result("A")))
    with pytest.raises(KeyError):
        service.detect_classify(request(deviceId="dev2"))


def test_busy_cancelled_and_lock_released(tmp_path, monkeypatch):
    service, locator, _ = build_service(
        tmp_path, monkeypatch, two_cards, classifier=FakeClassifier(lambda b: class_result("A"))
    )
    event = threading.Event()
    event.set()
    with pytest.raises(RuntimeError, match="cancelled"):
        service.detect_classify(request(), event)
    assert not locator.instances
    assert service._lock.acquire(blocking=False)
    try:
        with pytest.raises(RuntimeError, match="正忙"):
            service.detect_classify(request())
        with pytest.raises(RuntimeError, match="正忙"):
            service.classify(
                {"deviceId": "dev", "classifierModel": "cls", "boxes": [{"x": 0, "y": 0, "width": 5, "height": 5}]}
            )
    finally:
        service._lock.release()
    assert len(service.detect_classify(request())["detections"]) == 2


def test_cancel_during_locate_kills_the_locator_and_skips_classification(tmp_path, monkeypatch):
    cancel = threading.Event()

    def script(call, shape):
        cancel.set()  # 定位期间被撤销（扩展被禁用/卸载）
        return two_cards(call, shape)

    fake = FakeClassifier(lambda b: class_result("A"))
    service, locator, _ = build_service(tmp_path, monkeypatch, script, classifier=fake)
    before = service._display_frame
    with pytest.raises(RuntimeError, match="cancelled"):
        service.detect_classify(request(), cancel)
    assert locator.instances[0].stopped and not service._pool
    assert not fake.calls and service._display_frame == before


def test_cancel_between_classification_batches(tmp_path, monkeypatch):
    cancel = threading.Event()

    def script(call, shape):
        return [raw("目标", 0.9, 8 * (i % 25), 8 * (i // 25), 8 * (i % 25) + 6, 8 * (i // 25) + 6) for i in range(300)]

    def classify(box):
        cancel.set()
        return class_result("A")

    fake = FakeClassifier(classify)
    service, _, _ = build_service(tmp_path, monkeypatch, script, classifier=fake)
    regions = [{"id": "hand", "x": 0.0, "y": 0.0, "width": 1.0, "height": 1.0}]
    with pytest.raises(RuntimeError, match="cancelled"):
        service.detect_classify(request(regions=regions), cancel)
    assert len(fake.calls) == 1  # 第一批之后停下，不再分第二批


def test_locator_pool_is_reused_between_calls(tmp_path, monkeypatch):
    service, locator, _ = build_service(
        tmp_path, monkeypatch, two_cards, classifier=FakeClassifier(lambda b: class_result("A"))
    )
    service.detect_classify(request())
    service.detect_classify(request())
    assert len(locator.instances) == 1 and len(locator.instances[0].calls) == 2


def test_garbage_from_locator_is_skipped(tmp_path, monkeypatch):
    def script(call, shape):
        return [
            {"class": "目标"},
            {"class": 5, "conf": 0.9, "bbox": [1, 1, 5, 5]},
            raw("目标", float("nan"), 1, 1, 5, 5),
            raw("目标", 0.9, 30, 30, 30, 60),  # 零宽
            raw("目标", 0.9, -50, -50, -10, -10),  # 完全在裁片外 → 夹成零面积
            raw("目标", 0.9, 10, 5, 50, 95),
        ]

    service, _, _ = build_service(tmp_path, monkeypatch, script, classifier=FakeClassifier(lambda b: class_result("A")))
    result = service.detect_classify(request())
    assert result["located"] == 1 and result["detections"][0]["box"]["x"] == 110


def test_boxes_are_clamped_to_the_frame(tmp_path, monkeypatch):
    # 定位器给出越过区域右/下边缘的框：夹到区域（也就是帧）内，宽高始终 > 0。
    def script(call, shape):
        return [raw("目标", 0.9, 150, 60, 260, 140)]

    service, _, _ = build_service(tmp_path, monkeypatch, script, classifier=FakeClassifier(lambda b: class_result("A")))
    box = service.detect_classify(request())["detections"][0]["box"]
    assert box == {"x": 250, "y": 160, "width": 50, "height": 40}
    assert box["x"] + box["width"] <= FRAME_W and box["y"] + box["height"] <= FRAME_H


def test_detections_are_capped(tmp_path, monkeypatch):
    monkeypatch.setattr(newvision, "MAX_DETECTIONS", 3)
    from gamepilot.core.extensions import newclassify

    monkeypatch.setattr(newclassify, "MAX_DETECTIONS", 3)

    def script(call, shape):
        return [raw("目标", 0.9, 8 * i, 0, 8 * i + 6, 6) for i in range(10)]

    service, _, _ = build_service(tmp_path, monkeypatch, script, classifier=FakeClassifier(lambda b: class_result("A")))
    assert len(service.detect_classify(request())["detections"]) == 3


# ---- 真实运行时（假登记表 + 手写 ONNX）端到端 --------------------------------------------------


def test_end_to_end_with_real_runtime_and_a_color_probe_model(tmp_path, monkeypatch):
    from types import SimpleNamespace

    from tests.classifier.onnx_builder import linear_onnx, pixel_selector

    classes = ["r_tl", "g_tl", "b_tl", "r_br"]
    meta = {
        "classes": classes,
        "inputSize": [8, 8],
        "color": "rgb",
        "pad": 0.0,
        "input": {"name": "input", "layout": "NCHW", "channelOrder": "RGB", "range": "0-1"},
        "output": {"name": "logits"},
    }
    onnx = linear_onnx(pixel_selector(3, 8, 8, [(0, 0, 0), (1, 0, 0), (2, 0, 0), (0, 7, 7)]), 3, 8, 8)
    (tmp_path / "probe.onnx").write_bytes(onnx)
    registry = SimpleNamespace(
        read_meta=lambda name: meta if name == "probe" else None,
        onnx_path=lambda name: tmp_path / f"{name}.onnx",
        list_models=lambda: [{"name": "probe", "classes": classes, "inputSize": [8, 8], "color": "rgb"}],
    )
    frame = np.zeros((FRAME_H, FRAME_W, 3), np.uint8)
    frame[105:195, 110:150] = (0, 0, 255)  # 左边那张：红（BGR）
    frame[105:195, 160:200] = (255, 0, 0)  # 右边那张：蓝
    service, _, _ = build_service(tmp_path, monkeypatch, two_cards, frame=frame, real_runtime=True)
    monkeypatch.setattr(classifier_runtime, "_registry", lambda: registry)
    classifier_runtime.clear_cache()
    result = service.detect_classify(request(classifierModel="probe", minMargin=0, minConfidence=0.3))
    assert [(d["label"], d["box"]["x"]) for d in result["detections"]] == [("r_tl", 110), ("b_tl", 160)]
    assert result["detections"][1]["confidence"] > 0.99 and result["detections"][0]["confidence"] == pytest.approx(
        0.5, abs=1e-3
    )
    assert [c["id"] for c in service.models()["classifiers"]] == ["probe"]
    with pytest.raises(ValueError, match=r"分类器不存在.*ghost"):
        service.detect_classify(request(classifierModel="ghost"))
    classifier_runtime.clear_cache()
