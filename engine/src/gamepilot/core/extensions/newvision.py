"""Read-only extension vision: connected frames and isolated registered fixed YOLO models."""

from __future__ import annotations

import base64
import contextlib
import copy
import hashlib
import json
import math
import threading
import time
from collections import OrderedDict
from pathlib import Path
from typing import Any

import cv2
import numpy as np

from ..classifier import classifier_runtime
from ..yolo import yolo_component, yolo_models
from ..yolo.yolo import YoloManager
from .play_regions import assign_overlapping_regions
from .turn_clock import detect_turn_clock

MAX_IMAGE_BYTES = 4 * 1024**2
MAX_PIXELS = 16_000_000
MAX_DETECTIONS = 2048
#: 区域裁图推理边长的下限（YOLO 步长 32 的倍数）。
_MIN_CROP_IMGSZ = 64
REGION_IDS = {"hand", "self", "up", "down", "bottom"}


def turn_clock_payload(frame, windows=None):
    """画面上的倒计时闹钟位置（轮到谁）；没有闹钟或分不清返回 None。检测失败不影响识别结果。"""
    try:
        clock = detect_turn_clock(frame, windows)
    except Exception:
        return None
    if clock is None:
        return None
    return {
        "seat": clock.seat,
        "source": clock.source,
        "box": {"x": clock.x, "y": clock.y, "width": clock.width, "height": clock.height},
        "score": clock.score,
    }


def check_cancel(cancel):
    if cancel is not None and cancel.is_set():
        raise RuntimeError("Extension vision cancelled")


def number(value, name):
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        raise ValueError(f"Invalid {name}")
    return float(value)


def regions(value):
    if not isinstance(value, list) or not 1 <= len(value) <= 5:
        raise ValueError("regions must contain 1–5 regions")
    result = []
    seen = set()
    for region in value:
        if not isinstance(region, dict) or set(region) != {"id", "x", "y", "width", "height"}:
            raise ValueError("Invalid region fields")
        ident = region["id"]
        if not isinstance(ident, str) or ident not in REGION_IDS or ident in seen:
            raise ValueError("Invalid or duplicate region id")
        seen.add(ident)
        x, y, width, height = (number(region[key], key) for key in ("x", "y", "width", "height"))
        if x < 0 or y < 0 or width <= 0 or height <= 0 or x + width > 1 or y + height > 1:
            raise ValueError("Region outside normalized image bounds")
        result.append((ident, x, y, width, height))
    return result


def _timings(locate_ms, classify_ms, started):
    timings = {"classifyMs": round(classify_ms, 1), "totalMs": round((time.perf_counter() - started) * 1000, 1)}
    if locate_ms is not None:
        timings = {"locateMs": round(locate_ms, 1), **timings}
    return timings


def check_frame_id(payload):
    if "frameId" in payload and (not isinstance(payload["frameId"], str) or not 1 <= len(payload["frameId"]) <= 128):
        raise ValueError("Invalid frameId")


class VisionService:
    """One bounded model pool, no global selected-model changes or device actions."""

    def __init__(self, sessions, *, factory=YoloManager):
        self.sessions = sessions
        self.factory = factory
        self._lock = threading.Lock()
        self._pool: OrderedDict[tuple[Any, ...], Any] = OrderedDict()
        self._match_cache = None
        self._display_frame = None

    def models(self):
        directory = yolo_component.model_dir().resolve()
        items = []
        for name in yolo_component.list_models():
            path = directory / name
            if (
                not isinstance(name, str)
                or any(c in name for c in "/\\:")
                or path.suffix.lower() != ".pt"
                or path.is_symlink()
                or path.resolve().parent != directory
            ):
                continue
            meta = yolo_models.read_meta(directory, name)
            if meta and meta.get("registered") and meta.get("modelType") == "fixed":
                classes = meta.get("classes")
                if isinstance(classes, list) and classes and all(isinstance(c, str) and c for c in classes):
                    role = "locator" if meta.get("role") == "locator" else "detector"
                    items.append({"id": name, "name": name, "classes": classes, "role": role})
        return {"models": items, "classifiers": classifier_runtime.list_classifiers()}

    def devices(self):
        devices = []
        for ident, session in list(self.sessions.sessions.items()):
            devices.append({"id": ident, "name": str(getattr(session.controller, "display_name", ident))})
        return {"devices": devices}

    def _frame(self, device_id):
        if not isinstance(device_id, str) or not device_id or len(device_id) > 256:
            raise ValueError("Invalid deviceId")
        session = self.sessions.get(device_id)
        # Capture publishes complete ndarray references; copying one captured reference
        # prevents crops/encoding from observing different frames as capture advances.
        with session.lock:
            original = session.last_frame
            if original is None:
                raise ValueError("Device has no captured frame")
            if (
                not isinstance(original, np.ndarray)
                or original.dtype != np.uint8
                or original.ndim != 3
                or original.shape[2] != 3
            ):
                raise ValueError("Unsupported device frame")
            if original.shape[0] * original.shape[1] > MAX_PIXELS or not original.size:
                raise ValueError("Device frame too large or empty")
            frame = np.ascontiguousarray(original).copy()
        digest = hashlib.sha256()
        digest.update(str(frame.shape).encode())
        digest.update(frame.data)
        return frame, digest.hexdigest()

    @staticmethod
    def _payload(frame, frame_id):
        height, width = frame.shape[:2]
        ok, encoded = cv2.imencode(".jpg", frame, [cv2.IMWRITE_JPEG_QUALITY, 85])
        if not ok:
            raise RuntimeError("Cannot encode device frame")
        # Bound base64 itself, not just its binary precursor.
        if (encoded.size + 2) // 3 * 4 > MAX_IMAGE_BYTES:
            raise ValueError("Encoded device image exceeds 4 MiB")
        return {
            "frameId": frame_id,
            "width": width,
            "height": height,
            "imageBase64": base64.b64encode(encoded).decode("ascii"),
        }

    def capture(self, payload, cancel=None):
        if set(payload) != {"deviceId"}:
            raise ValueError("Invalid capture parameters")
        check_cancel(cancel)
        if not self._lock.acquire(blocking=False):
            raise RuntimeError("Vision service is busy")
        try:
            frame, frame_id = self._frame(payload["deviceId"])
            result = self._payload(frame, frame_id)
            check_cancel(cancel)
            self._display_frame = (payload["deviceId"], frame_id, dict(result))
            return result
        finally:
            self._lock.release()

    def _frame_for(self, device_id, frame_id=None):
        """取本次识别用的帧（调用方持有 ``_lock``）→ ``(frame, frameId, 截图载荷)``。

        给了 ``frame_id`` = 固定「界面当前显示的那张截图」：必须是同一设备、同一 frameId 的最近展示帧，
        并且用界面显示的那份 JPEG 解码出的像素，而不是更新的采集或编码前的原始数组；否则报「截图已失效」。
        没给 = 抓设备当前帧。
        """
        if frame_id is None:
            frame, fresh_id = self._frame(device_id)
            return frame, fresh_id, self._payload(frame, fresh_id)
        snapshot = self._display_frame
        if snapshot is None or snapshot[:2] != (device_id, frame_id):
            raise ValueError("截图已失效，请刷新截图")
        self.sessions.get(device_id)
        result = dict(snapshot[2])
        frame = cv2.imdecode(np.frombuffer(base64.b64decode(result["imageBase64"]), dtype=np.uint8), cv2.IMREAD_COLOR)
        if frame is None:
            raise ValueError("截图已失效，请刷新截图")
        return frame, snapshot[1], result

    def match_templates(self, payload, cancel=None):
        from .newtemplates import match_frame

        if (
            set(payload) - {"deviceId", "regions", "templates", "confidence", "frameId"}
            or not {"deviceId", "regions", "templates"} <= payload.keys()
        ):
            raise ValueError("Invalid template matching parameters")
        rois = regions(payload["regions"])
        check_frame_id(payload)
        check_cancel(cancel)
        if not self._lock.acquire(blocking=False):
            raise RuntimeError("Vision service is busy")
        try:
            frame, frame_id, result = self._frame_for(payload["deviceId"], payload.get("frameId"))
            displayed = dict(result)
            digest = hashlib.sha256(
                json.dumps(payload, sort_keys=True, separators=(",", ":"), allow_nan=False).encode()
            )
            digest.update(str(frame.shape).encode())
            height, width = frame.shape[:2]
            for _, rx, ry, rw, rh in rois:
                # Exactly mirror match_frame's floor/ceil crop geometry, including
                # fractional right/bottom edge pixels.
                x, y = int(rx * width), int(ry * height)
                right, bottom = min(width, math.ceil((rx + rw) * width)), min(height, math.ceil((ry + rh) * height))
                digest.update(np.ascontiguousarray(frame[y:bottom, x:right]).data)
            key = digest.hexdigest()
            check_cancel(cancel)
            if self._match_cache is not None and self._match_cache[0] == key:
                matched = copy.deepcopy(self._match_cache[1])
            else:
                matched = match_frame(frame, payload["templates"], rois, payload.get("confidence", 0.8), cancel)
                check_cancel(cancel)
                self._match_cache = (key, copy.deepcopy(matched))
            result.update(matched)
            check_cancel(cancel)
            self._display_frame = (payload["deviceId"], frame_id, displayed)
            return result
        finally:
            self._lock.release()

    def _model(self, ident):
        if not isinstance(ident, str) or ident not in {item["id"] for item in self.models()["models"]}:
            raise ValueError("Model is not an installed registered fixed model")
        path = yolo_component.model_dir() / ident
        info = path.stat()
        signature = (ident, str(path.resolve()), info.st_size, info.st_mtime_ns)
        manager = self._pool.pop(signature, None)
        if manager is None:
            while len(self._pool) >= 2:
                _, old = self._pool.popitem(last=False)
                old.shutdown()
            manager = self.factory(model=ident)
        self._pool[signature] = manager
        return signature, manager

    def chess(self, payload, cancel=None, extension_dir=None):
        """象棋棋盘识别：模型随扩展包分发，不在包内就明确报错。"""
        from . import chessvision

        if set(payload) != {"deviceId"}:
            raise ValueError("Invalid chess recognition parameters")
        if extension_dir is None:
            raise RuntimeError("Chess recognition needs the extension package")
        model = Path(extension_dir) / "models" / "chessboard.onnx"
        if not model.is_file():
            raise RuntimeError("扩展包里没有棋盘模型 models/chessboard.onnx，请更新扩展")
        check_cancel(cancel)
        frame, frame_id = self._frame(payload["deviceId"])
        result = self._payload(frame, frame_id)
        try:
            found = chessvision.recognize(frame, str(model), cancel)
        except chessvision.BoardNotFoundError:
            # 没有棋盘不是错误：照常返回最新截图，让界面保留已有网格、继续显示画面。
            found = {
                "found": False,
                "board": ["........." for _ in range(10)],
                "camp": "red",
                "grid": None,
                "pieces": 0,
            }
        check_cancel(cancel)
        found.setdefault("found", True)
        result.update(found)
        return result

    def gomoku(self, payload, cancel=None):
        """五子棋棋盘识别：纯传统视觉，不需要模型；没有棋盘时照常返回截图（found: False）。"""
        from . import gomokuvision

        if set(payload) != {"deviceId"}:
            raise ValueError("Invalid gomoku recognition parameters")
        check_cancel(cancel)
        if not self._lock.acquire(blocking=False):
            raise RuntimeError("Vision service is busy")
        try:
            frame, frame_id = self._frame(payload["deviceId"])
            result = self._payload(frame, frame_id)
            try:
                found = gomokuvision.recognize(frame, cancel)
            except gomokuvision.BoardNotFoundError:
                found = {"found": False, "board": ["." * 15 for _ in range(15)], "grid": None, "stones": 0}
            check_cancel(cancel)
            found.setdefault("found", True)
            result.update(found)
            return result
        finally:
            self._lock.release()

    def go(self, payload, cancel=None):
        """围棋棋盘识别（19/13/9 路自动判断）：纯传统视觉；没有棋盘时照常返回截图（found: False）。"""
        from . import govision

        if set(payload) != {"deviceId"}:
            raise ValueError("Invalid go recognition parameters")
        check_cancel(cancel)
        if not self._lock.acquire(blocking=False):
            raise RuntimeError("Vision service is busy")
        try:
            frame, frame_id = self._frame(payload["deviceId"])
            result = self._payload(frame, frame_id)
            try:
                found = govision.recognize(frame, cancel)
            except govision.BoardNotFoundError:
                found = govision.empty_result()
            check_cancel(cancel)
            found.setdefault("found", True)
            result.update(found)
            return result
        finally:
            self._lock.release()

    def _locator(self, ident):
        """定位器 = 任意已登记的固定类别模型（类别被忽略）；错误用中文说清楚怎么办。"""
        if not isinstance(ident, str) or not ident or any(c in ident for c in "/\\:"):
            raise ValueError("定位器模型名称无效，请从 vision.models 返回的列表里选择")
        try:
            return self._model(ident)
        except ValueError:
            if ident in yolo_component.list_models():
                raise ValueError(
                    f"模型 {ident} 不是已登记的固定类别检测模型，不能用作定位器；请在模型训练里训练「定位器」"
                ) from None
            raise ValueError(f"定位器模型不存在：{ident}。请先在模型训练里训练定位器") from None

    @contextlib.contextmanager
    def _cancel_guard(self, signature, model, cancel):
        """取消时由后台线程持续撤销模型 worker；离开时若已取消，把模型移出池并关闭。"""
        stopped = threading.Event()

        def watch():
            while not stopped.wait(0.025):
                if cancel is not None and cancel.is_set():
                    # Startup may be in progress: keep revoking until the call
                    # leaves, so a worker published after the first stop is killed.
                    model.shutdown()

        watcher = threading.Thread(target=watch, name="extension-vision-cancel", daemon=True)
        watcher.start()
        try:
            yield
        finally:
            stopped.set()
            watcher.join(timeout=2)
            if cancel is not None and cancel.is_set():
                self._pool.pop(signature, None)
                model.shutdown()

    @staticmethod
    def _locate(model, frame, rois, confidence, iou, imgsz, cancel):
        """逐区域裁图 → 检测模型 → 把框平移回整帧像素坐标。``detect`` 与 ``detect_classify`` 共用。"""
        height, width = frame.shape[:2]
        detections = []
        for ident, rx, ry, rw, rh in rois:
            check_cancel(cancel)
            x1, y1 = int(rx * width), int(ry * height)
            x2, y2 = min(width, math.ceil((rx + rw) * width)), min(height, math.ceil((ry + rh) * height))
            # 定位器按整帧训练：小区域裁出来再按 imgsz 推理会被放大数倍，目标比训练时大得多而漏检
            # （底牌区只有 ~170×90 像素，放大到 960 后 3 张牌一个都找不到）。
            # 所以按「整帧缩到 imgsz」的同一比例给裁图定推理边长（向上取 32 的倍数，不超过 imgsz）。
            crop_imgsz = min(
                imgsz,
                max(_MIN_CROP_IMGSZ, math.ceil(imgsz * max(x2 - x1, y2 - y1) / max(width, height) / 32) * 32),
            )
            raw, _, _ = model.preview(
                frame[y1:y2, x1:x2].copy(),
                [],
                conf=confidence,
                iou=iou,
                imgsz=crop_imgsz,
                tile=False,
                tile_size=640,
                tile_overlap=0.2,
            )
            check_cancel(cancel)
            for item in raw[:MAX_DETECTIONS]:
                try:
                    label = item["class"]
                    score = number(item["conf"], "detection confidence")
                    bx1, by1, bx2, by2 = (number(v, "box") for v in item["bbox"])
                    if not isinstance(label, str) or not label or not confidence <= score <= 1:
                        continue
                    bx1, bx2 = max(0, min(x2 - x1, bx1)), max(0, min(x2 - x1, bx2))
                    by1, by2 = max(0, min(y2 - y1, by1)), max(0, min(y2 - y1, by2))
                    if bx2 <= bx1 or by2 <= by1:
                        continue
                    detections.append(
                        {
                            "label": label,
                            "confidence": score,
                            "regionId": ident,
                            "box": {"x": x1 + bx1, "y": y1 + by1, "width": bx2 - bx1, "height": by2 - by1},
                        }
                    )
                    if len(detections) >= MAX_DETECTIONS:
                        break
                except (KeyError, TypeError, ValueError):
                    continue
        return detections[:MAX_DETECTIONS]

    def detect(self, payload, cancel=None):
        if (
            set(payload) - {"modelId", "deviceId", "regions", "confidence"}
            or not {"modelId", "deviceId", "regions"} <= payload.keys()
        ):
            raise ValueError("Invalid detect parameters")
        rois = regions(payload["regions"])
        confidence = number(payload.get("confidence", 0.25), "confidence")
        if not 0 <= confidence <= 1:
            raise ValueError("Invalid confidence")
        check_cancel(cancel)
        if not self._lock.acquire(blocking=False):
            raise RuntimeError("Vision model is busy")
        try:
            signature, model = self._model(payload["modelId"])
            frame, frame_id = self._frame(payload["deviceId"])
            result = self._payload(frame, frame_id)
            with self._cancel_guard(signature, model, cancel):
                result["detections"] = self._locate(model, frame, rois, confidence, 0.5, 640, cancel)
            return result
        finally:
            self._lock.release()

    def detect_classify(self, payload, cancel=None):
        """定位器找框 → 从整帧裁图 → 分类器批量分类 → 阈值过滤。契约见 newclassify / docs/tool-extensions.md。"""
        from . import newclassify

        request = newclassify.parse_detect_classify(payload)
        check_cancel(cancel)
        if not self._lock.acquire(blocking=False):
            raise RuntimeError("视觉服务正忙，请稍后重试")
        try:
            started = time.perf_counter()
            classifier = classifier_runtime.load(request.classifier_model)
            signature, model = self._locator(request.locator_model)
            frame, frame_id, result = self._frame_for(request.device_id, request.frame_id)
            displayed = dict(result)
            with self._cancel_guard(signature, model, cancel):
                located = self._locate(
                    model, frame, request.rois, request.locator_confidence, request.iou, request.imgsz, cancel
                )
            locate_ms = (time.perf_counter() - started) * 1000
            check_cancel(cancel)
            items = [
                {"regionId": it["regionId"], "box": it["box"], "locatorConfidence": it["confidence"]}
                for it in newclassify.merge_located(located, request.iou)
            ]
            items = assign_overlapping_regions(items, request.rois, frame.shape[1])
            outcome = newclassify.classify_items(
                classifier, frame, items, request.thresholds, source="locator+classifier", cancel=cancel
            )
            result.update(
                {
                    "detections": outcome.detections,
                    "ambiguous": outcome.ambiguous,
                    "rejected": outcome.rejected,
                    "located": len(items),
                    "timings": _timings(locate_ms, outcome.classify_ms, started),
                    "turnClock": turn_clock_payload(frame, request.clock_regions),
                }
            )
            check_cancel(cancel)
            self._display_frame = (request.device_id, frame_id, displayed)
            return result
        finally:
            self._lock.release()

    def classify(self, payload, cancel=None):
        """对调用方给的整帧像素框分类（不跑定位器）。"""
        from . import newclassify

        request = newclassify.parse_classify(payload)
        check_cancel(cancel)
        if not self._lock.acquire(blocking=False):
            raise RuntimeError("视觉服务正忙，请稍后重试")
        try:
            started = time.perf_counter()
            classifier = classifier_runtime.load(request.classifier_model)
            frame, frame_id, result = self._frame_for(request.device_id, request.frame_id)
            displayed = dict(result)
            height, width = frame.shape[:2]
            items = []
            for position, (region_id, *box) in enumerate(request.boxes):
                clamped = newclassify.clamp_box(tuple(box), width, height)
                if clamped is None:
                    raise ValueError(f"第 {position + 1} 个框超出画面范围（画面 {width}×{height}）")
                x, y, w, h = clamped
                items.append(
                    {"regionId": region_id, "box": {"x": x, "y": y, "width": w, "height": h}, "index": position}
                )
            outcome = newclassify.classify_items(
                classifier, frame, items, request.thresholds, source="classifier", cancel=cancel
            )
            result.update(
                {
                    "detections": outcome.detections,
                    "ambiguous": outcome.ambiguous,
                    "rejected": outcome.rejected,
                    "timings": _timings(None, outcome.classify_ms, started),
                }
            )
            check_cancel(cancel)
            self._display_frame = (request.device_id, frame_id, displayed)
            return result
        finally:
            self._lock.release()

    def shutdown(self):
        with self._lock:
            for model in self._pool.values():
                model.shutdown()
            self._pool.clear()
            self._match_cache = None
        self._display_frame = None
