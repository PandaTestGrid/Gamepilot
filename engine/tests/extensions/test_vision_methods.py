from __future__ import annotations

import inspect
import threading
import time
from concurrent.futures import ThreadPoolExecutor

import pytest
from classify_support import FakeClassifier, build_service, class_result, request
from test_extensions import Models, package

from gamepilot.core.classifier import classifier_runtime
from gamepilot.core.extensions import Extensions, manager, vision_methods
from gamepilot.core.extensions.vision_methods import VISION_EXPENSIVE, VISION_METHODS
from gamepilot.rpc import extensions as rpc_extensions

NEW_METHODS = ("vision.detectClassify", "vision.classify")


class Server:
    def __init__(self):
        self.handlers = {}

    def method(self, name):
        def decorate(handler):
            self.handlers[name] = handler
            return handler

        return decorate


# ---- 白名单常量 ---------------------------------------------------------------------------------


def test_whitelist_constants_are_the_single_source_of_truth():
    assert manager.VISION_METHODS is VISION_METHODS and manager.VISION_EXPENSIVE is VISION_EXPENSIVE
    assert rpc_extensions.VISION_METHODS is VISION_METHODS
    assert set(NEW_METHODS) <= VISION_METHODS and set(NEW_METHODS) <= VISION_EXPENSIVE
    assert VISION_EXPENSIVE < VISION_METHODS
    assert {"vision.models", "vision.devices"} == VISION_METHODS - VISION_EXPENSIVE
    assert isinstance(VISION_METHODS, frozenset) and isinstance(VISION_EXPENSIVE, frozenset)
    assert {
        "vision.models", "vision.devices", "vision.capture", "vision.detect", "vision.matchTemplates",
        "vision.chess", "vision.gomoku", "vision.go", "vision.detectClassify", "vision.classify",
    } == VISION_METHODS  # fmt: skip


def test_no_hand_copied_whitelists_remain():
    rpc_source, manager_source = inspect.getsource(rpc_extensions), inspect.getsource(manager)
    assert '"vision.' not in rpc_source  # rpc 层只读常量
    for method in VISION_METHODS - {"vision.models", "vision.devices"}:  # 这两个在列表分支里还会各出现一次
        # manager 里每个方法名至多出现一次（分发链），不能再有整份集合字面量。
        assert manager_source.count(f'"{method}"') <= 1, f"{method} 疑似手抄白名单"
    assert "VISION_METHODS" in manager_source and "VISION_EXPENSIVE" in manager_source
    assert vision_methods.VISION_METHODS is VISION_METHODS


def test_rpc_routes_every_whitelisted_method_and_nothing_else(monkeypatch):
    class Manager:
        def configure_perf(self, provider):
            self.perf = provider

        def configure_vision(self, provider):
            self.provider = provider

        def vision(self, ident, method, payload, cancel):
            assert not cancel.is_set()
            return {"method": method}

    monkeypatch.setattr(rpc_extensions, "EXTENSIONS", Manager())
    server = Server()
    rpc_extensions.register(server, object())
    call = server.handlers["extension.call"]
    for method in sorted(VISION_METHODS):
        assert call({"id": "tool", "method": method, "params": {}}) == {"method": method}
    for method in (
        "vision.detectclassify",
        "vision.classify ",
        "vision.Classify",
        "vision.",
        "vision.train",
        "device.screenshot",
    ):
        with pytest.raises(ValueError):
            call({"id": "tool", "method": method, "params": {}})
    with pytest.raises(ValueError, match="扩展参数必须是对象"):
        call({"id": "tool", "method": "vision.classify", "params": []})


# ---- Extensions.vision：权限 / 设备 / 忙 / 取消 ---------------------------------------------------


@pytest.fixture
def installed(tmp_path, monkeypatch):
    fake = FakeClassifier(lambda box: class_result("A"))
    models = tmp_path / "models"
    models.mkdir()
    service, _, _ = build_service(models, monkeypatch, classifier=fake)
    ext = Extensions(tmp_path / "installed", Models())
    ext.configure_vision(service)
    ext.install(package(tmp_path, {"permissions": ["vision.read"]}))
    yield ext, service, fake
    ext.shutdown()


def classify_payload():
    return {"deviceId": "dev", "classifierModel": "cls", "boxes": [{"x": 1, "y": 1, "width": 9, "height": 9}]}


@pytest.mark.parametrize("method", NEW_METHODS)
def test_new_methods_need_vision_read(tmp_path, installed, method):
    ext, _, _ = installed
    ext.install(package(tmp_path, {"permissions": ["storage"]}))
    payload = request() if method == "vision.detectClassify" else classify_payload()
    with pytest.raises(PermissionError, match=r"vision\.read"):
        ext.vision("test-tool", method, payload)
    ext.install(package(tmp_path, {"permissions": ["vision.read"]}))
    assert ext.vision("test-tool", method, payload)["detections"] is not None


@pytest.mark.parametrize("method", NEW_METHODS)
def test_new_methods_refuse_disabled_extension_and_unknown_device(installed, method):
    ext, _, _ = installed
    payload = request() if method == "vision.detectClassify" else classify_payload()
    with pytest.raises(KeyError):  # 设备必须是引擎里已有的会话（与 vision.gomoku / vision.go 同规则）
        ext.vision("test-tool", method, {**payload, "deviceId": "dev2"})
    ext.set_enabled("test-tool", False)
    with pytest.raises(PermissionError, match="disabled"):
        ext.vision("test-tool", method, payload)


@pytest.mark.parametrize("method", NEW_METHODS)
def test_new_methods_dispatch_to_the_provider_with_payload_and_cancel(tmp_path, installed, method):
    ext, _, _ = installed
    seen = []

    class Provider:
        def models(self):
            return {"models": [], "classifiers": []}

        def devices(self):
            return {"devices": []}

        def shutdown(self):
            pass

        def detect_classify(self, payload, cancel):
            seen.append(("detect_classify", payload, cancel))
            return {"ok": 1}

        def classify(self, payload, cancel):
            seen.append(("classify", payload, cancel))
            return {"ok": 2}

    ext._vision = Provider()
    result = ext.vision("test-tool", method, {"x": 1})
    assert result == {"ok": 1 if method == "vision.detectClassify" else 2}
    name, payload, cancel = seen[0]
    assert name == ("detect_classify" if method == "vision.detectClassify" else "classify")
    assert payload == {"x": 1} and not cancel.is_set()
    with pytest.raises(ValueError, match="object"):
        ext.vision("test-tool", method, [])


@pytest.mark.parametrize("method", NEW_METHODS)
def test_new_methods_are_exclusive_per_extension_and_cancelled_on_disable(installed, method):
    ext, _, _ = installed
    started = threading.Event()

    class Blocking:
        def models(self):
            return {"models": []}

        def devices(self):
            return {"devices": []}

        def shutdown(self):
            pass

        def detect_classify(self, payload, cancel):
            started.set()
            while not cancel.is_set():
                time.sleep(0.005)
            raise RuntimeError("cancelled")

        classify = detect_classify

    ext._vision = Blocking()
    other = next(m for m in NEW_METHODS if m != method)
    with ThreadPoolExecutor() as pool:
        active = pool.submit(ext.vision, "test-tool", method, {})
        assert started.wait(2)
        for expensive in (other, "vision.detect", "vision.capture", "vision.gomoku", method):
            with pytest.raises(RuntimeError, match="busy"):
                ext.vision("test-tool", expensive, {})
        assert ext.vision("test-tool", "vision.models", {}) == {"models": []}  # 列表方法不占名额
        ext.set_enabled("test-tool", False)
        with pytest.raises(RuntimeError, match="cancelled"):
            active.result(timeout=2)
    ext.set_enabled("test-tool", True)
    assert "test-tool" not in ext._vision_busy


def test_busy_slot_is_released_after_validation_errors(installed):
    ext, _, _ = installed
    for _ in range(3):
        with pytest.raises(ValueError, match="不支持的参数"):
            ext.vision("test-tool", "vision.detectClassify", {"deviceId": "dev", "bogus": 1})
    assert ext.vision("test-tool", "vision.classify", classify_payload())["detections"]


def test_models_lists_roles_and_classifiers_while_keeping_old_fields(tmp_path, monkeypatch):
    service, _, _ = build_service(
        tmp_path,
        monkeypatch,
        models=[{"id": "cls", "name": "cls", "classes": ["A", "B"], "inputSize": [32, 96], "color": "rgb"}],
    )
    listing = service.models()
    assert listing["models"] == [
        {"id": "cards.pt", "name": "cards.pt", "classes": ["A", "K"], "role": "detector"},
        {"id": "loc.pt", "name": "loc.pt", "classes": ["目标"], "role": "locator"},
    ]  # prompt 模型不列；旧字段 id/name/classes 不变
    assert listing["classifiers"] == [
        {"id": "cls", "name": "cls", "classes": ["A", "B"], "inputSize": [32, 96], "color": "rgb"}
    ]
    assert set(listing) == {"models", "classifiers"}


def test_models_survive_a_broken_classifier_registry(tmp_path, monkeypatch):
    service, _, _ = build_service(tmp_path, monkeypatch, real_runtime=True)

    def boom():
        raise OSError("disk gone")

    monkeypatch.setattr(classifier_runtime, "_registry", boom)
    assert service.models()["classifiers"] == [] and len(service.models()["models"]) == 2


def test_detect_still_uses_legacy_locator_parameters(tmp_path, monkeypatch):
    # detect() 抽出 _locate 后行为不变：iou 0.5、imgsz 640、不带分类器字段。
    service, locator, _ = build_service(
        tmp_path, monkeypatch, lambda call, shape: [{"class": "A", "conf": 0.9, "bbox": [2, 3, 12, 13]}]
    )
    result = service.detect(
        {
            "deviceId": "dev",
            "modelId": "cards.pt",
            "confidence": 0.5,
            "regions": [{"id": "hand", "x": 0.5, "y": 0.2, "width": 0.5, "height": 0.5}],
        }
    )
    assert result["detections"] == [
        {"label": "A", "confidence": 0.9, "regionId": "hand", "box": {"x": 202, "y": 43, "width": 10, "height": 10}}
    ]
    call = locator.instances[0].calls[0]
    assert (call["conf"], call["iou"], call["imgsz"], call["tile"]) == (0.5, 0.5, 320, False)
    assert set(result) == {"frameId", "width", "height", "imageBase64", "detections"}


def test_small_region_keeps_full_frame_scale_instead_of_upscaling(tmp_path, monkeypatch):
    # 底牌区这类小区域：裁图不能被放大到 imgsz，否则目标比训练时大得多、定位器漏检。
    service, locator, _ = build_service(
        tmp_path, monkeypatch, lambda call, shape: [{"class": "A", "conf": 0.9, "bbox": [2, 3, 12, 13]}]
    )
    service.detect(
        {
            "deviceId": "dev",
            "modelId": "cards.pt",
            "confidence": 0.5,
            "regions": [{"id": "bottom", "x": 0.5, "y": 0.0, "width": 0.09, "height": 0.1}],
        }
    )
    assert locator.instances[0].calls[0]["imgsz"] == 64
