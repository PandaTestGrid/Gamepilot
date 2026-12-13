from __future__ import annotations

import importlib.util
import json
import os
from pathlib import Path
from types import SimpleNamespace

import cv2
import numpy as np
import pytest

from gamepilot.core.classifier import classifier_registry, classifier_runtime
from gamepilot.core.classifier.classifier_runtime import ClassifierError, ClassifierModel

from .onnx_builder import linear_onnx, pixel_selector

FIXTURES = Path(__file__).resolve().parents[1] / "fixtures" / "classifier"
FIXTURE_ONNX = FIXTURES / "tiny-cls.onnx"
FIXTURE_META = json.loads((FIXTURES / "tiny-cls.json").read_text(encoding="utf-8"))
HAS_ORT = importlib.util.find_spec("onnxruntime") is not None


@pytest.fixture(autouse=True)
def _clean_cache():
    classifier_runtime.clear_cache()
    yield
    classifier_runtime.clear_cache()


def gray_crop(k: int, width: int = 40, height: int = 120) -> np.ndarray:
    """fixture 的合成规则：纯色、亮度 0.03 + 0.94·k/14 就是第 k 类。"""
    value = round((0.03 + 0.94 * k / 14) * 255)
    return np.full((height, width, 3), value, dtype=np.uint8)


def fake_registry(tmp_path, models: dict[str, tuple[bytes, dict]]):
    """把 ``classifier_runtime._registry`` 换成指向 tmp_path 的假登记表。"""

    def onnx_path(name):
        return tmp_path / f"{name}.onnx"

    def read_meta(name):
        entry = models.get(name)
        return entry[1] if entry else None

    for name, (data, meta) in models.items():
        (tmp_path / f"{name}.onnx").write_bytes(data)
        (tmp_path / f"{name}.json").write_text(json.dumps(meta), encoding="utf-8")
    return SimpleNamespace(
        onnx_path=onnx_path,
        read_meta=read_meta,
        list_models=lambda: [
            {"name": n, "classes": m["classes"], "inputSize": m["inputSize"], "color": m.get("color", "rgb")}
            for n, (_, m) in models.items()
        ],
    )


@pytest.fixture
def tiny(tmp_path, monkeypatch):
    registry = fake_registry(tmp_path, {"tiny-cls": (FIXTURE_ONNX.read_bytes(), FIXTURE_META)})
    monkeypatch.setattr(classifier_runtime, "_registry", lambda: registry)
    return registry


def probe_meta(**overrides):
    meta = {
        "classes": ["r_tl", "g_tl", "b_tl", "r_br"],
        "inputSize": [8, 8],
        "color": "rgb",
        "pad": 0.0,
        "input": {"name": "input", "layout": "NCHW", "channelOrder": "RGB", "range": "0-1"},
        "output": {"name": "logits"},
    }
    meta.update(overrides)
    return meta


def probe_onnx(channels=3):
    picks = [(0, 0, 0), (1 % channels, 0, 0), (2 % channels, 0, 0), (0, 7, 7)]
    return linear_onnx(pixel_selector(channels, 8, 8, picks), channels, 8, 8)


def probe(meta=None, backend="auto", channels=3) -> ClassifierModel:
    return ClassifierModel("probe", meta or probe_meta(), probe_onnx(channels), backend)


BACKENDS = ["auto", "cv2"] + (["onnxruntime"] if HAS_ORT else [])


# ---- 登记名 / 校验 ------------------------------------------------------------------------------


@pytest.mark.parametrize("name", ["", "..", ".", "a/b", "a\\b", "..\\x", "C:/x", "a b", "中文", None, 5, "x" * 129])
def test_load_rejects_unsafe_names(tiny, name):
    with pytest.raises(ClassifierError, match="名称无效"):
        classifier_runtime.load(name)


def test_load_missing_model_is_actionable_chinese(tiny):
    with pytest.raises(ClassifierError, match=r"分类器不存在.*absent.*训练分类器"):
        classifier_runtime.load("absent")


def test_load_missing_onnx_file(tiny, tmp_path):
    (tmp_path / "tiny-cls.onnx").unlink()
    with pytest.raises(ClassifierError, match="模型文件缺失"):
        classifier_runtime.load("tiny-cls")


def test_corrupt_onnx_is_reported_not_crashed(tmp_path, monkeypatch):
    registry = fake_registry(tmp_path, {"bad": (b"not an onnx", probe_meta())})
    monkeypatch.setattr(classifier_runtime, "_registry", lambda: registry)
    with pytest.raises(ClassifierError, match="无法加载"):
        classifier_runtime.load("bad")


def test_meta_disagreeing_with_model_is_rejected(tmp_path, monkeypatch):
    wrong_classes = probe_meta(classes=["a", "b"])
    registry = fake_registry(tmp_path, {"m": (probe_onnx(), wrong_classes)})
    monkeypatch.setattr(classifier_runtime, "_registry", lambda: registry)
    with pytest.raises(ClassifierError, match="与登记不一致"):
        classifier_runtime.load("m")
    with pytest.raises(ClassifierError, match=r"与登记不一致|无法加载"):
        probe(probe_meta(inputSize=[16, 16]))


@pytest.mark.parametrize(
    "change",
    [
        {"classes": []},
        {"classes": ["a", "a"]},
        {"classes": [1]},
        {"inputSize": [32]},
        {"inputSize": [32.0, 96]},
        {"inputSize": [2, 96]},
        {"color": "cmyk"},
        {"pad": 0.9},
        {"pad": True},
        {"cropTop": 0},
        {"input": {"layout": "NHWC"}},
        {"input": {"channelOrder": "HSV"}},
        {"input": {"range": "-1-1"}},
        {"input": {"name": ""}},
    ],
)
def test_spec_validation(change):
    with pytest.raises(ClassifierError):
        classifier_runtime.parse_spec({**probe_meta(), **change})


def test_spec_defaults_and_gray():
    spec = classifier_runtime.parse_spec({"classes": ["a", "b"], "inputSize": [32, 96], "color": "gray"})
    assert (spec.width, spec.height, spec.channels, spec.pad) == (32, 96, 1, 0.0)
    assert spec.channel_order == "RGB" and spec.scale == pytest.approx(1 / 255)
    assert (spec.input_name, spec.output_name) == ("input", "logits") and spec.crop_top is None


# ---- fixture 模型：形状 / top1 / top2 / margin --------------------------------------------------


def test_fixture_outputs_consistent_scores_and_distinguishes_brightness(tiny):
    # fixture 是随机小训练出的网络，并非每一类都准：这里只断言形状、分数自洽、确定性与区分度。
    model = classifier_runtime.load("tiny-cls")
    assert model.classes == tuple(FIXTURE_META["classes"]) and len(model.classes) == 15
    assert (model.spec.width, model.spec.height) == (32, 96)
    crops = [gray_crop(k) for k in range(15)]
    results = model.classify(crops)
    assert len(results) == 15 and len({r.index for r in results}) >= 8
    assert results == model.classify(crops)
    for r in results:
        assert r.label == model.classes[r.index] and 0 < r.confidence <= 1 and r.second_index != r.index
        assert r.second_label == model.classes[r.second_index]
        assert r.confidence >= r.second_confidence >= 0
        assert r.margin == pytest.approx(r.confidence - r.second_confidence)
        assert r.confidence + r.second_confidence <= 1 + 1e-9


def test_single_class_model_margin_equals_confidence():
    meta = probe_meta(classes=["only"])
    model = ClassifierModel("one", meta, linear_onnx(pixel_selector(3, 8, 8, [(0, 0, 0)]), 3, 8, 8))
    (result,) = model.classify([np.zeros((10, 10, 3), np.uint8)])
    assert result.second_index is None and result.second_label is None
    assert result.confidence == pytest.approx(1.0) and result.margin == pytest.approx(1.0)


def test_softmax_is_stable_for_huge_logits():
    probs = classifier_runtime.softmax(np.array([[1000.0, 0.0, -1000.0]], dtype=np.float32))
    assert np.isfinite(probs).all() and probs[0, 0] == pytest.approx(1.0) and probs.sum() == pytest.approx(1.0)


def test_batch_limits_and_bad_crops(tiny):
    model = classifier_runtime.load("tiny-cls")
    assert len(model.classify([gray_crop(0, 8, 8)] * 256)) == 256
    with pytest.raises(ValueError, match="一次最多分类 256"):
        model.classify([gray_crop(0, 8, 8)] * 257)
    with pytest.raises(ValueError, match="一次最多分类"):
        model.classify([])
    for bad in (np.zeros((5, 5), np.uint8), np.zeros((5, 5, 3), np.float32), np.zeros((0, 5, 3), np.uint8), "x"):
        with pytest.raises(ValueError):
            model.classify([bad])


@pytest.mark.skipif(not HAS_ORT, reason="没有 onnxruntime，无法比对两种后端")
def test_both_backends_agree_on_fixture():
    ort_model = ClassifierModel("t", FIXTURE_META, FIXTURE_ONNX.read_bytes(), "onnxruntime")
    cv_model = ClassifierModel("t", FIXTURE_META, FIXTURE_ONNX.read_bytes(), "cv2")
    assert ort_model.backend == "onnxruntime" and cv_model.backend == "cv2.dnn"
    rng = np.random.default_rng(3)
    crops = [rng.integers(0, 256, (60, 20, 3), dtype=np.uint8) for _ in range(12)] + [gray_crop(k) for k in range(15)]
    a, b = ort_model.classify(crops), cv_model.classify(crops)
    assert [r.index for r in a] == [r.index for r in b]
    assert np.allclose([r.confidence for r in a], [r.confidence for r in b], atol=1e-4)
    assert np.allclose([r.margin for r in a], [r.margin for r in b], atol=1e-4)


def test_cv2_backend_survives_changing_batch_sizes():
    # 回归：opencv 5.0 的 dnn 在同一个 Net 上批大小 1→3→13 会让整个进程崩溃，后端必须逐张推理。
    model = ClassifierModel("t", FIXTURE_META, FIXTURE_ONNX.read_bytes(), "cv2")
    for size in (1, 3, 13, 1, 20, 2):
        assert len(model.classify([gray_crop(k % 15) for k in range(size)])) == size


def test_auto_falls_back_to_cv2_when_onnxruntime_is_missing(monkeypatch):
    import builtins

    real_import = builtins.__import__

    def no_ort(name, *args, **kwargs):
        if name == "onnxruntime":
            raise ImportError("blocked")
        return real_import(name, *args, **kwargs)

    monkeypatch.setattr(builtins, "__import__", no_ort)
    model = ClassifierModel("t", FIXTURE_META, FIXTURE_ONNX.read_bytes(), "auto")
    assert model.backend == "cv2.dnn"
    assert model.classify([gray_crop(4)])[0].label in model.classes
    with pytest.raises(ClassifierError, match="onnxruntime"):
        ClassifierModel("t", FIXTURE_META, FIXTURE_ONNX.read_bytes(), "onnxruntime")


# ---- 预处理：通道顺序 / 缩放 / 朝向 / 灰度 -------------------------------------------------------


def test_to_tensor_row_scales_to_unit_range_and_orders_channels():
    spec = classifier_runtime.parse_spec(probe_meta())
    crop = np.zeros((40, 40, 3), np.uint8)
    crop[:] = (10, 20, 30)  # BGR
    row = classifier_runtime.to_tensor_row(crop, spec)
    assert row.shape == (3, 8, 8) and row.dtype == np.float32
    assert np.allclose(row[0], 30 / 255) and np.allclose(row[1], 20 / 255) and np.allclose(row[2], 10 / 255)
    bgr = classifier_runtime.parse_spec(probe_meta(input={"channelOrder": "BGR"}))
    assert np.allclose(classifier_runtime.to_tensor_row(crop, bgr)[0], 10 / 255)
    raw = classifier_runtime.parse_spec(probe_meta(input={"range": "0-255"}))
    assert np.allclose(classifier_runtime.to_tensor_row(crop, raw)[0], 30.0)


def test_resize_target_is_width_by_height():
    spec = classifier_runtime.parse_spec({"classes": ["a"], "inputSize": [32, 96]})
    row = classifier_runtime.to_tensor_row(np.zeros((255, 77, 3), np.uint8), spec)
    assert row.shape == (3, 96, 32)  # [C,H,W]：inputSize 是 [宽, 高]


@pytest.mark.parametrize("backend", BACKENDS)
def test_model_sees_rgb_not_bgr(backend):
    model = probe(backend=backend)
    red = np.zeros((16, 16, 3), np.uint8)
    red[:, :, 2] = 255
    blue = np.zeros((16, 16, 3), np.uint8)
    blue[:, :, 0] = 255
    assert [r.label for r in model.classify([red, blue])] == ["r_tl", "b_tl"]
    # 元数据声明 BGR：同一张图改变含义。
    bgr = probe(probe_meta(input={"channelOrder": "BGR", "range": "0-1"}), backend)
    assert [r.label for r in bgr.classify([red, blue])] == ["b_tl", "r_tl"]


@pytest.mark.parametrize("backend", BACKENDS)
def test_model_is_orientation_sensitive_no_flip(backend):
    model = probe(backend=backend)
    top_left = np.zeros((16, 16, 3), np.uint8)
    top_left[:8, :8, 2] = 255
    bottom_right = np.zeros((16, 16, 3), np.uint8)
    bottom_right[8:, 8:, 2] = 255
    assert [r.label for r in model.classify([top_left, bottom_right])] == ["r_tl", "r_br"]


def test_gray_model_uses_one_channel():
    meta = probe_meta(color="gray", classes=["tl", "br"])
    model = ClassifierModel("g", meta, linear_onnx(pixel_selector(1, 8, 8, [(0, 0, 0), (0, 7, 7)]), 1, 8, 8))
    img = np.zeros((16, 16, 3), np.uint8)
    img[8:, 8:] = 255
    assert model.classify([img])[0].label == "br"
    assert classifier_runtime.parse_spec(meta).channels == 1


# ---- 从整帧裁：外扩 / 夹边 / cropTop ------------------------------------------------------------


def test_crop_window_pad_clamp_and_empty():
    shape = (100, 200, 3)
    assert classifier_runtime.crop_window(shape, (50, 20, 40, 20), 0.0, None) == (50, 20, 90, 40)
    assert classifier_runtime.crop_window(shape, (50, 20, 40, 20), 0.1, None) == (46, 18, 94, 42)
    assert classifier_runtime.crop_window(shape, (-10, -10, 30, 30), 0.1, None) == (0, 0, 23, 23)
    assert classifier_runtime.crop_window(shape, (190, 90, 30, 30), 0.1, None) == (187, 87, 200, 100)
    # cropTop：先收成上部 50%，外扩按收后的高度算。
    assert classifier_runtime.crop_window(shape, (50, 20, 40, 40), 0.1, 0.5) == (46, 18, 94, 42)
    for outside in ((300, 10, 20, 20), (10, 300, 20, 20), (-50, 10, 20, 20)):
        with pytest.raises(ValueError, match="超出画面"):
            classifier_runtime.crop_window(shape, outside, 0.05, None)


def test_crop_boxes_shape_values_and_pad_context():
    frame = np.zeros((100, 200, 3), np.uint8)
    frame[20:40, 50:90] = (10, 20, 30)
    batch = classifier_runtime.crop_boxes(frame, [(50, 20, 40, 20), (0, 0, 20, 20)], 0.0, (8, 16))
    assert batch.shape == (2, 3, 16, 8) and batch.dtype == np.float32 and batch.flags["C_CONTIGUOUS"]
    assert np.allclose(batch[0, 0], 30 / 255) and np.allclose(batch[0, 2], 10 / 255)
    assert np.allclose(batch[1], 0)
    padded = classifier_runtime.crop_boxes(frame, [(50, 20, 40, 20)], 0.5, (8, 16))
    assert padded[0, 0].min() == 0 and padded[0, 0].max() == pytest.approx(30 / 255)  # 外扩带进了背景
    gray = classifier_runtime.crop_boxes(frame, [(50, 20, 40, 20)], 0.0, (8, 16), "gray")
    assert gray.shape == (1, 1, 16, 8)
    with pytest.raises(ValueError, match="一次最多分类"):
        classifier_runtime.crop_boxes(frame, [(0, 0, 5, 5)] * 257, 0.0, (8, 8))
    with pytest.raises(ValueError, match="超出画面"):
        classifier_runtime.crop_boxes(frame, [(500, 500, 5, 5)], 0.0, (8, 8))


def test_crop_boxes_are_not_limited_to_a_region_and_use_whole_frame():
    frame = np.zeros((100, 200, 3), np.uint8)
    frame[:, 100:] = 255
    straddle = classifier_runtime.crop_boxes(frame, [(90, 10, 20, 20)], 0.0, (8, 8))
    assert straddle[0, 0, :, :4].max() == 0 and straddle[0, 0, :, 4:].min() == 1.0


def test_classify_boxes_uses_metadata_pad_and_crop_top_with_overrides():
    model = probe(probe_meta(pad=0.3))
    # 红色方块 (4..12) 外是黑色：外扩把黑边带进了裁片，两个角都变黑 → 四类平分。
    frame = np.zeros((24, 24, 3), np.uint8)
    frame[4:12, 4:12, 2] = 255
    box = (4, 4, 8, 8)
    tight = model.classify_boxes(frame, [box], pad=0.0)[0]
    assert tight.label == "r_tl" and tight.confidence == pytest.approx(0.5, abs=1e-3)  # r_tl 与 r_br 同时亮
    default_pad = model.classify_boxes(frame, [box])[0]  # 缺省用元数据 pad=0.3
    assert default_pad.confidence == pytest.approx(0.25, abs=1e-3)
    # cropTop：上半黑、下半红的牌，只看上半就什么都看不到。
    card = np.zeros((32, 32, 3), np.uint8)
    card[8:16, :, 2] = 255
    whole = model.classify_boxes(card, [(0, 0, 16, 16)], pad=0.0)[0]
    top = model.classify_boxes(card, [(0, 0, 16, 16)], pad=0.0, crop_top=0.5)[0]
    assert whole.label == "r_br" and top.confidence == pytest.approx(0.25, abs=1e-3)
    meta_top = probe(probe_meta(pad=0.0, cropTop=0.5))
    assert meta_top.classify_boxes(card, [(0, 0, 16, 16)])[0].confidence == pytest.approx(0.25, abs=1e-3)
    assert meta_top.classify_boxes(card, [(0, 0, 16, 16)], crop_top=1.0)[0].label == "r_br"
    with pytest.raises(ValueError, match="一次最多分类"):
        model.classify_boxes(card, [(0, 0, 8, 8)] * 257)


# ---- 缓存 / 重载 --------------------------------------------------------------------------------


def test_cache_reuses_reloads_on_change_and_is_lru_bounded(tmp_path, monkeypatch):
    models = {n: (probe_onnx(), probe_meta()) for n in ("a", "b", "c")}
    registry = fake_registry(tmp_path, models)
    monkeypatch.setattr(classifier_runtime, "_registry", lambda: registry)
    first = classifier_runtime.load("a")
    assert classifier_runtime.load("a") is first
    classifier_runtime.load("b")
    classifier_runtime.load("c")  # 超过 2 个：最久没用的 a 被淘汰
    assert len(classifier_runtime._cache) == 2
    assert classifier_runtime.load("a") is not first
    # 文件变了（内容长度不同 + mtime 前进）自动重载，并替换掉旧条目而不是堆积。
    reloaded = classifier_runtime.load("a")
    data = linear_onnx(pixel_selector(3, 8, 8, [(0, 0, 0), (1, 0, 0), (2, 0, 0), (0, 7, 7)], gain=31.0), 3, 8, 8)
    path = tmp_path / "a.onnx"
    path.write_bytes(data)
    os.utime(path, ns=(path.stat().st_atime_ns, path.stat().st_mtime_ns + 5_000_000))
    changed = classifier_runtime.load("a")
    assert changed is not reloaded and len([k for k in classifier_runtime._cache if k[0] == str(path)]) == 1


def test_cache_key_includes_backend(tiny):
    a = classifier_runtime.load("tiny-cls", "cv2")
    b = classifier_runtime.load("tiny-cls", "auto")
    assert a is not b and a.backend == "cv2.dnn"


# ---- 登记列表 -----------------------------------------------------------------------------------


def test_list_classifiers_filters_and_never_raises(monkeypatch):
    good = {"name": "ok", "classes": ["a", "b"], "inputSize": [32, 96], "color": "rgb", "pad": 0.05}
    items = [
        good,
        {"name": "../x", "classes": ["a"], "inputSize": [1, 1]},
        {"name": "n"},
        "junk",
        {**good, "name": "x", "classes": []},
    ]
    monkeypatch.setattr(classifier_runtime, "_registry", lambda: SimpleNamespace(list_models=lambda: items))
    assert classifier_runtime.list_classifiers() == [
        {"id": "ok", "name": "ok", "classes": ["a", "b"], "inputSize": [32, 96], "color": "rgb"}
    ]

    def boom():
        raise OSError("disk")

    monkeypatch.setattr(classifier_runtime, "_registry", lambda: SimpleNamespace(list_models=boom))
    assert classifier_runtime.list_classifiers() == []


# ---- 与 WP-A 真登记表的衔接 ----------------------------------------------------------------------


def test_runtime_works_through_the_real_registry(tmp_path, monkeypatch):
    monkeypatch.setattr(classifier_registry, "classifier_dir", lambda: tmp_path)
    classifier_registry.register("real-cls", FIXTURE_ONNX, FIXTURE_META)
    listed = classifier_runtime.list_classifiers()
    assert [c["id"] for c in listed] == ["real-cls"] and listed[0]["inputSize"] == [32, 96]
    model = classifier_runtime.load("real-cls")
    assert model.classify([gray_crop(9)])[0].label in model.classes
    assert classifier_runtime.load("real-cls") is model
    with pytest.raises(ClassifierError, match="分类器不存在"):
        classifier_runtime.load("nope")
    for evil in ("../real-cls", "real-cls/../real-cls", "..", "real-cls.onnx\\..\\x"):
        with pytest.raises(ClassifierError):
            classifier_runtime.load(evil)


def test_probe_cv2_image_roundtrip_sanity():
    # 防止测试夹具自身偷换概念：cv2.resize 对整数倍纯色块保持块边界。
    img = np.zeros((16, 16, 3), np.uint8)
    img[:8, :8] = 255
    small = cv2.resize(img, (8, 8), interpolation=cv2.INTER_AREA)
    assert small[:4, :4].min() == 255 and small[4:, :].max() == 0
