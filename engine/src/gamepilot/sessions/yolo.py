"""YoloService: extracted session responsibility; shared state belongs to DeviceSession."""

from __future__ import annotations

import base64
import binascii
import contextlib
import hashlib
import math
import os
import time
import uuid
from typing import TYPE_CHECKING, Any

import cv2
import numpy as np

from ..core.geometry import Rect
from ..core.graph import GRAPH_WRITE_LOCK, Graph, validate_recognizer_label
from ..core.image_codec import decode_frame_data_url, read_image_file, write_image_file
from ..core.yolo.yolo_prompts import reference_config, text_prompts
from .models import _load_graph

if TYPE_CHECKING:
    from .device import DeviceSession


def _write_example_image(path: str, image: np.ndarray) -> None:
    """AI 示例参考图落盘：中文路径也能写（见 core.image_codec）。"""
    try:
        write_image_file(path, image)
    except OSError as error:
        raise RuntimeError(f"示例参考图保存失败：{path}（{error}）") from error


def sync_recognizer_update(session: DeviceSession, graph: Graph, old: str, new: str) -> None:
    """Patch only this material and references; live engine state stays intact."""
    with session.lock:
        targets = [session.graph] if session._same_root(session.project.root, graph.base_dir) else []
        targets.extend(
            runner.graph for runner in session.runners.values() if session._same_root(runner.root, graph.base_dir)
        )
        seen: set[int] = set()
        for live in targets:
            if id(live) in seen or old not in live.specs:
                continue
            seen.add(id(live))
            live.add_recognizer(old, graph.specs[new])
            live.rename_recognizer(old, new)
            live.add_recognizer(new, graph.specs[new])
        for engine in [session.engine, *(runner.engine for runner in session.runners.values())]:
            if id(engine.graph) not in seen:
                continue
            for label in (old, new):
                engine.detections.pop(label, None)
                vote = getattr(engine, "_vote", None) or getattr(engine, "vote", None)
                if vote is not None:
                    vote.update(label, False)
        if id(session.engine.graph) in seen:
            session._view_snapshot = None


def graph_recognizer_detail(graph: Graph, label: str) -> dict[str, Any]:
    """读取工作流里的 AI 配置和示例；磁盘素材预览不依赖设备连接。"""
    spec = dict(graph.specs.get(label) or {})
    if not spec:
        raise RuntimeError(f"识别器不存在: {label}")
    if spec.get("type") != "yolo":
        raise RuntimeError(f"{label} 不是 AI 识别器")
    examples: list[dict[str, Any]] = []
    for item in spec.get("examples") or []:
        if not isinstance(item, dict):
            continue
        template = str(item.get("template") or "")
        path = template if os.path.isabs(template) else os.path.join(graph.base_dir, template)
        payload = ""
        width = height = 0
        if template and os.path.isfile(path):
            image = read_image_file(path)
            if image is not None:
                height, width = image.shape[:2]
                ok, buffer = cv2.imencode(".jpg", image, [int(cv2.IMWRITE_JPEG_QUALITY), 90])
                if ok:
                    payload = "data:image/jpeg;base64," + base64.b64encode(buffer.tobytes()).decode("ascii")
        examples.append(
            {
                "rect": item.get("rect"),
                "label": str(item.get("label") or label),
                "image": payload,
                "width": int(width),
                "height": int(height),
            }
        )
    raw_roi = spec.get("roi")
    roi = None
    if raw_roi is not None:
        try:
            roi = Rect.parse(raw_roi).clamp().to_list()
        except (TypeError, ValueError, KeyError):
            roi = None
    return {
        "label": label,
        "threshold": float(spec.get("threshold", 0.3)),
        "search": spec.get("search") if spec.get("search") in ("region", "full") else "region",
        "roi": roi,
        "imgsz": int(spec.get("imgsz") or 640),
        "tile": bool(spec.get("tile", False)),
        "tileSize": int(spec.get("tile_size") or 640),
        "tileOverlap": float(spec.get("tile_overlap", 0.2)),
        "examples": examples,
        "classes": list(spec.get("classes") or []),
        "textPrompts": text_prompts(spec.get("textPrompts")),
    }


def _decode_frame_data_url(data: object) -> np.ndarray | None:
    """兼容旧名：实现已移到 core/image_codec.py（辅助标注也用它）。"""
    return decode_frame_data_url(data)


def _split_by_class(session: DeviceSession, label: str, spec: dict[str, Any], *, update: bool) -> dict[str, Any]:
    """Validate the entire batch before writing any assets or publishing graph changes."""
    with session.lock, GRAPH_WRITE_LOCK:
        graph = _load_graph(session.project)
        original = validate_recognizer_label(label)
        existing = dict(graph.specs.get(original) or {})
        if update:
            if existing.get("type") != "yolo":
                raise RuntimeError(f"识别器 {original} 不是 AI 识别器或不存在")
        elif original in graph.specs:
            raise ValueError(f"已经有同名识别器: {original}")
        prepared = {**existing, **spec}
        prepared.pop("splitByClass", None)
        if prepared.get("type") != "yolo":
            raise ValueError("splitByClass 仅支持 yolo 识别器")
        raw = prepared.get("examples")
        if not isinstance(raw, list) or not raw:
            raise ValueError("按类别保存至少需要一个示例")
        groups: dict[str, list[dict[str, Any]]] = {}
        writes: list[tuple[str, np.ndarray]] = []
        token = uuid.uuid4().hex[:12]
        old_examples = existing.get("examples") or []
        for index, item in enumerate(raw):
            if not isinstance(item, dict):
                raise ValueError("examples 每项必须是示例对象")
            name = validate_recognizer_label(str(item.get("label") or "").strip() or original)
            if name in graph.specs and (not update or name != original):
                raise ValueError(f"已经有同名识别器: {name}")
            raw_rect = item.get("rect")
            if not isinstance(raw_rect, (list, tuple, dict)):
                raise ValueError("示例 rect 必须是有效的归一化框")
            parsed = Rect.parse(raw_rect)
            rect = parsed.to_list()
            if any(not math.isfinite(value) for value in rect) or parsed.w <= 0 or parsed.h <= 0:
                raise ValueError("示例 rect 必须是有效的归一化框")
            image = _decode_frame_data_url(item.get("image"))
            if item.get("image") is not None and image is None:
                raise ValueError("示例 image 必须是有效图片 data URL")
            if image is None and update:
                old = old_examples[index] if index < len(old_examples) else {}
                template = str(old.get("template") or "")
                if not template or not os.path.isfile(os.path.join(graph.base_dir, template)):
                    raise RuntimeError("示例参考图缺失，请重新框选")
            else:
                if image is None:
                    image = session.last_frame
                if image is None:
                    raise RuntimeError("还没有可用画面：先连接设备、等画面出来再框选示例")
                template = f"templates/{name}_{token}_ai{index}.png"
                writes.append((os.path.join(graph.base_dir, template), image))
            groups.setdefault(name, []).append({"template": template, "rect": rect, "label": name})
        prepared["classes"] = []
        if prepared.get("roi", ...) is None:
            prepared.pop("roi")
        replacements = {name: {**prepared, "examples": examples} for name, examples in groups.items()}
        # Preserve legacy container identity and references unless it is itself one class.
        if update and original not in groups:
            replacements[original] = {**prepared, "examples": [item for group in groups.values() for item in group]}
        for name, value in replacements.items():
            graph.add_recognizer(name, value)  # builds/validates each spec before any I/O
        written: list[str] = []
        try:
            for path, image in writes:
                written.append(path)
                _write_example_image(path, image)
            graph.save()
        except Exception:
            for path in written:
                with contextlib.suppress(OSError):
                    os.remove(path)
            raise
        # Publish only affected materials; do not reset live workflow execution.
        if update:
            sync_recognizer_update(session, graph, original, original)
        live_graphs = [session.graph] if session._same_root(session.project.root, graph.base_dir) else []
        live_graphs.extend(
            runner.graph for runner in session.runners.values() if session._same_root(runner.root, graph.base_dir)
        )
        for live in live_graphs:
            for name, value in replacements.items():
                if not update or name != original:
                    live.add_recognizer(name, value)
        session._view_snapshot = None
        return {
            "label": original if update else next(iter(groups)),
            "labels": list(groups),
            "graph": graph.to_dict(),
            "refs": {"nodes": 0, "edges": 0, "scores": 0, "flowSteps": 0},
        }


class OfflinePreviewSession:
    """没有设备会话时的预览宿主：模型标注只处理数据集里已录好的帧。

    `preview_yolo` 只需要项目目录（放预览参考图缓存）、device id 与冻结帧表；
    画面必须由调用方通过 `targetImage` 显式传入，不会去抓实时帧。
    """

    def __init__(self, project: Any, device_id: str) -> None:
        self.project = project
        self.device_id = device_id
        self.last_frame = None
        self._preview_frames: dict[str, Any] = {}


class YoloService:
    def __init__(self, session: DeviceSession) -> None:
        self.session = session

    def add_recognizer(self, label: str, spec: dict[str, Any]) -> dict[str, Any]:
        """新建识别器（不录模板）：AI 识别等"语义型"识别器用。

        与录制流程共用同一套落盘 + 热重载；label 唯一性在这里校验。
        """
        self.session._require_workflow()
        if spec.get("splitByClass") is True:
            return _split_by_class(self.session, label, spec, update=False)
        with self.session.lock:
            clean = validate_recognizer_label(label)
            if clean in self.session.graph.recognizers:
                raise RuntimeError(f"已经有同名识别器: {clean}")
            prepared = dict(spec)
            if "textPrompts" in spec:
                prepared["textPrompts"] = text_prompts(spec.get("textPrompts"))
            raw_examples = prepared.get("examples") or []
            if raw_examples:
                materialized = []
                for index, item in enumerate(raw_examples):
                    if not isinstance(item, dict):
                        continue
                    # 每个示例都可以带自己的冻结帧（快照）；没带才退回当前画面
                    source = _decode_frame_data_url(item.get("image"))
                    if source is None:
                        source = self.session.last_frame
                    if source is None:
                        raise RuntimeError("还没有可用画面：先连接设备、等画面出来再框选示例")
                    filename = f"{clean}_ai{index}.png"
                    path = os.path.join(self.session.project.templates_dir, filename)
                    _write_example_image(path, source)
                    materialized.append(
                        {
                            "template": f"templates/{filename}",
                            "rect": item.get("rect"),
                            "label": item.get("label") or clean,
                        }
                    )
                prepared["examples"] = materialized
            if "roi" in prepared and prepared["roi"] is None:
                prepared.pop("roi")
            self.session.graph.add_recognizer(clean, prepared)
            self.session.graph.save()
            self.session.reload_graph()
            return {"label": clean, "graph": self.session.graph.to_dict()}

    def add_example(self, label: str, rect: list[float], image: object = None) -> dict[str, Any]:
        """给已有的 AI 识别器追加一个示例框（可带示例自己的快照）。"""
        self.session._require_workflow()
        with self.session.lock:
            spec = dict(self.session.graph.specs.get(label) or {})
            if spec.get("type") != "yolo":
                raise RuntimeError(f"识别器 {label} 不是 AI 识别器")
            source = _decode_frame_data_url(image)
            if source is None:
                source = self.session.last_frame
            if source is None:
                raise RuntimeError("还没有可用画面：先连接设备、等画面出来再框选示例")
            examples = list(spec.get("examples") or [])
            index = len(examples)
            filename = f"{label}_ai{index}.png"
            path = os.path.join(self.session.project.templates_dir, filename)
            _write_example_image(path, source)
            examples.append({"template": f"templates/{filename}", "rect": list(rect), "label": label})
            spec["examples"] = examples
            self.session.graph.add_recognizer(label, spec)
            self.session.graph.save()
            self.session.reload_graph()
            return {"label": label, "examples": len(examples), "graph": self.session.graph.to_dict()}

    def recognizer_detail(self, label: str) -> dict[str, Any]:
        """读取一个 AI 识别器的配置 + 示例（参考图转 JPEG 回传，供编辑弹窗预览）。"""
        self.session._require_workflow()
        with self.session.lock:
            return graph_recognizer_detail(self.session.graph, label)

    def recognizer_update(self, label: str, spec: dict[str, Any], new_label: str | None = None) -> dict[str, Any]:
        """一次保存配置与可选新名称；素材路径不随纯改名而失效。"""
        self.session._require_workflow()
        if spec.get("splitByClass") is True:
            return _split_by_class(self.session, label, spec, update=True)
        with self.session.lock, GRAPH_WRITE_LOCK:
            graph = _load_graph(self.session.project)
            existing = dict(graph.specs.get(label) or {})
            if not existing:
                raise RuntimeError(f"识别器不存在: {label}")
            if existing.get("type") != "yolo":
                raise RuntimeError(f"{label} 不是 AI 识别器")
            final_label = validate_recognizer_label(new_label) if new_label is not None else label
            if final_label != label and final_label in graph.specs:
                raise ValueError(f"已经有同名识别器: {final_label}")
            raw_examples = spec.get("examples", existing.get("examples", []))
            classes = spec.get("classes", existing.get("classes", []))
            if not isinstance(classes, list) or any(not isinstance(item, str) or not item.strip() for item in classes):
                raise ValueError("classes 必须是非空类别名称组成的数组")
            if not isinstance(raw_examples, list):
                raise ValueError("examples 必须是数组")
            prompts = text_prompts(spec.get("textPrompts", existing.get("textPrompts")))
            prepared = dict(spec)
            prepared["classes"] = classes
            if "textPrompts" in spec:
                prepared["textPrompts"] = prompts
            materialized = []
            writes = []
            old_examples = existing.get("examples") or []
            for index, item in enumerate(raw_examples):
                if not isinstance(item, dict):
                    continue
                image = _decode_frame_data_url(item.get("image"))
                if image is not None:
                    template = f"templates/{final_label}_ai{index}.png"
                    path = os.path.join(self.session.project.root, template)
                    writes.append((path, image))
                else:
                    old = old_examples[index] if index < len(old_examples) else {}
                    template = str(old.get("template") or "")
                    path = os.path.join(self.session.project.root, template)
                    if not template or not os.path.isfile(path):
                        raise RuntimeError("示例参考图缺失，请重新框选")
                materialized.append(
                    {"template": template, "rect": item.get("rect"), "label": item.get("label") or label}
                )
            if not materialized and not classes and not prompts:
                # Preserve workflow references when all reference samples become
                # training annotations; an empty recognizer cannot infer.
                prepared["enabled"] = False
            prepared["examples"] = materialized
            existing.update(prepared)
            # roi 传 null = 用户点了「清除 ROI」：把旧值删掉，否则会残留成全屏的局部区域
            if "roi" in prepared and prepared["roi"] is None:
                existing.pop("roi", None)
            graph.add_recognizer(label, existing)
            refs = graph.rename_recognizer(label, final_label)
            for path, image in writes:
                _write_example_image(path, image)
            from ..core.workflow_annotations import rename as rename_annotations

            rename_annotations(self.session.project.root, label, final_label)
            graph.save()
            referenced = {
                os.path.realpath(os.path.join(self.session.project.root, str(example.get("template") or "")))
                for value in graph.specs.values()
                for example in value.get("examples", [])
                if isinstance(example, dict)
            }
            for index, old_example in enumerate(old_examples):
                if not isinstance(old_example, dict):
                    continue
                # Preserve reused files; same-name shrinking keeps legacy cleanup.
                if final_label != label and (
                    index >= len(raw_examples) or _decode_frame_data_url(raw_examples[index].get("image")) is None
                ):
                    continue
                old_path = os.path.realpath(
                    os.path.join(self.session.project.root, str(old_example.get("template") or ""))
                )
                if old_path not in referenced:
                    with contextlib.suppress(OSError):
                        os.remove(old_path)
            sync_recognizer_update(self.session, graph, label, final_label)
            return {"label": final_label, "graph": graph.to_dict(), "refs": refs}

    def preview_yolo(
        self,
        preview_id: str,
        examples: list[dict[str, Any]],
        *,
        conf: float = 0.3,
        iou: float = 0.45,
        imgsz: int = 640,
        tile: bool = False,
        tile_size: int = 640,
        tile_overlap: float = 0.2,
        freeze: bool = True,
        assist_model: str | None = None,
        target_image: str | None = None,
        target_id: str | None = None,
        classes: list[str] | None = None,
        text_prompts_input: list[dict[str, str]] | None = None,
        roi: list[float] | tuple[float, float, float, float] | None = None,
    ) -> dict[str, Any]:
        """弹窗「实时检测」预览：用示例框在画面上跑一次检测。

        `freeze=True`（默认）时，同一个 previewId 只取一次帧：之后标注/调参/检测都
        基于这张静态图，画面不会动、框也不会闪；`freeze=False` 才用实时帧。
        """
        from ..core.yolo.yolo import YOLO_ASSIST_POOL, YOLO_MANAGER

        if assist_model is not None:
            # Validate before touching files, frozen frames or the global runtime.
            assist_model, _ = YOLO_ASSIST_POOL.validate_model(assist_model)
        classes = [] if classes is None else classes
        if not isinstance(classes, list) or any(not isinstance(item, str) or not item.strip() for item in classes):
            raise ValueError("classes 必须是非空类别名称组成的数组")
        prompts = text_prompts(text_prompts_input)
        explicit_frame = None
        if target_image is not None:
            # An explicitly selected history frame must never fall back to a newer live frame.
            if not isinstance(target_image, str):
                raise ValueError("targetImage 必须是有效图片 data URL")
            header, separator, payload = target_image.partition(",")
            if not separator or not header.startswith("data:image/") or not header.endswith(";base64"):
                raise ValueError("targetImage 必须是有效图片 data URL")
            try:
                base64.b64decode(payload, validate=True)
            except (ValueError, binascii.Error):
                raise ValueError("targetImage 必须是有效图片 data URL") from None
            explicit_frame = _decode_frame_data_url(target_image)
            if explicit_frame is None:
                raise ValueError("targetImage 无法解码为图片")
        if explicit_frame is None and self.session.last_frame is None:
            raise RuntimeError("还没有可用画面：先连接设备、等画面出来")
        if not examples and not classes and not prompts:
            raise RuntimeError("先框一个示例或选择类别")
        safe = "".join(ch for ch in preview_id if ch.isalnum() or ch in "-_")[:64] or "default"
        # Separate reference files/frozen-frame keys from regular runtime previews.
        namespace = f"assist-{assist_model}" if assist_model is not None else "runtime"
        safe = f"{hashlib.sha256(namespace.encode()).hexdigest()[:8]}-{hashlib.sha256(safe.encode()).hexdigest()[:12]}"
        base = os.path.join(
            self.session.project.templates_dir,
            ".ai-preview",
            hashlib.sha256(self.session.device_id.encode()).hexdigest()[:12],
            hashlib.sha256(namespace.encode()).hexdigest()[:8],
        )
        target = os.path.join(base, safe)
        fresh = not os.path.isdir(target)
        os.makedirs(target, exist_ok=True)
        # Capture a stable source reference; last_frame can advance concurrently.
        source_frame = self.session.last_frame
        frame: Any
        # 冻结帧：同一会话里复用第一次的帧
        if explicit_frame is not None:
            frame = explicit_frame
        elif freeze:
            frame = self.session._preview_frames.get(safe)
            if frame is None or fresh:
                if source_frame is None:
                    raise RuntimeError("还没有可用画面")
                frame = source_frame.copy()
                self.session._preview_frames = {
                    key: value
                    for key, value in self.session._preview_frames.items()
                    if not key.startswith(f"{hashlib.sha256(namespace.encode()).hexdigest()[:8]}-")
                }
                self.session._preview_frames[safe] = frame
        else:
            if source_frame is None:
                raise RuntimeError("还没有可用画面")
            frame = source_frame.copy()
            self.session._preview_frames.pop(safe, None)
        # Do not remove another preview's references while its worker may still be using them.
        prepared: list[dict[str, Any]] = []
        for index, item in enumerate(examples):
            rect = item.get("rect")
            if not isinstance(rect, (list, tuple)) or len(rect) != 4:
                continue
            example_image = _decode_frame_data_url(item.get("image"))
            reference = example_image if example_image is not None else frame
            # Worker config keys include path, not file content. A content-addressed path
            # invalidates visual embeddings when the same example slot gets a new image.
            digest = hashlib.sha256(reference.tobytes() + str(reference.shape).encode("ascii")).hexdigest()[:16]
            path = os.path.join(target, f"{index}-{digest}.png")
            if not os.path.exists(path):
                try:
                    write_image_file(path, reference)
                except OSError as error:
                    raise RuntimeError(f"预览参考图保存失败：{path}（{error}）") from error
            prepared.append({"path": path, "rect": [float(v) for v in rect], "label": str(item.get("label") or "目标")})
        prepared.extend(reference_config(prompts))
        if not prepared and not classes:
            raise RuntimeError("示例框不合法")
        height, width = frame.shape[:2]
        region = None
        if roi is not None:
            try:
                region = Rect.parse(roi).clamp()
            except (TypeError, ValueError, KeyError):
                raise RuntimeError("ROI 必须是 [x, y, w, h] 数组") from None
            if region.w <= 0 or region.h <= 0:
                raise RuntimeError("ROI 搜索区域为空")
        # 示例框和 YOLOE 视觉提示都是整帧归一化坐标；预览也必须整帧推理，
        # 不能裁 ROI 后继续传原坐标，否则预览框与保存后的运行时坐标系不一致。
        started = time.perf_counter()
        lease = (
            YOLO_ASSIST_POOL.lease(assist_model) if assist_model is not None else contextlib.nullcontext(YOLO_MANAGER)
        )
        try:
            with lease as preview_manager:
                dets, queue_ms, infer_ms = preview_manager.preview(
                    frame,
                    prepared,
                    conf=float(conf),
                    iou=float(iou),
                    imgsz=int(imgsz),
                    tile=bool(tile),
                    tile_size=int(tile_size),
                    tile_overlap=float(tile_overlap),
                )
                preview_device = preview_manager.device
        except Exception as exc:
            if assist_model is not None:
                raise RuntimeError(f"辅助模型预览失败（{assist_model}）：{exc}") from exc
            raise
        allowed_classes = set(classes) | {item["label"] for item in prepared}
        if allowed_classes:
            dets = [det for det in dets if det.get("class") in allowed_classes]
        if region is not None:
            x0, y0, rw, rh = region.to_pixels((width, height))
            filtered: list[dict[str, Any]] = []
            for det in dets:
                box = det.get("bbox")
                if not isinstance(box, list) or len(box) != 4:
                    continue
                cx = (float(box[0]) + float(box[2])) / 2
                cy = (float(box[1]) + float(box[3])) / 2
                if x0 <= cx <= x0 + rw and y0 <= cy <= y0 + rh:
                    filtered.append(det)
            dets = filtered
        return {
            "dets": dets,
            "ms": round((time.perf_counter() - started) * 1000, 1),
            "inferMs": round(infer_ms, 1),
            "queueMs": round(queue_ms, 1),
            "device": preview_device,
            "width": width,
            "height": height,
            **({"targetId": target_id} if target_id is not None else {}),
        }
