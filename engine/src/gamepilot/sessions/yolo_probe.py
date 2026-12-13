"""AI 识别器的「运行时判定」与「按保存参数试跑」。

拆出 `YoloService` 的独立关注点：`recognizer.live` 只读引擎当前判定（不触发推理），
`recognizer.probe` 用已保存参数同步试跑一次（走预览通道，会暂停运行时约 3 秒）。
两者都用 session（DeviceSession 或测试替身），不复制会话状态，避免服务文件继续膨胀。
"""

from __future__ import annotations

import time
from typing import TYPE_CHECKING, Any

from ..core.recognizer import YOLO_REASON_IDLE, YoloRecognizer, build_recognizer
from ..core.yolo.yolo import PREVIEW_HOLD_S, YOLO_MANAGER

if TYPE_CHECKING:
    from .device import DeviceSession


def yolo_spec_summary(spec: dict[str, Any]) -> dict[str, Any]:
    """给界面看的已保存参数摘要（`recognizer.live/probe` 原样回传）。"""
    raw_classes = spec.get("classes")
    if isinstance(raw_classes, str):
        classes = [item.strip() for item in raw_classes.replace("，", ",").split(",") if item.strip()]
    elif isinstance(raw_classes, (list, tuple)):
        classes = [str(item).strip() for item in raw_classes if str(item).strip()]
    else:
        classes = []
    raw_roi = spec.get("roi")
    roi: list[float] | None = None
    if isinstance(raw_roi, (list, tuple)) and len(raw_roi) == 4:
        try:
            roi = [float(value) for value in raw_roi]
        except (TypeError, ValueError):
            roi = None
    try:
        threshold = float(spec.get("threshold", 0.3))
        imgsz = int(spec.get("imgsz") or 640)
        tile_size = int(spec.get("tile_size") or 640)
    except (TypeError, ValueError):
        threshold, imgsz, tile_size = 0.3, 640, 640
    search = str(spec.get("search") or "region").strip().lower()
    return {
        "threshold": threshold,
        "imgsz": imgsz,
        "tile": bool(spec.get("tile", False)),
        "tileSize": tile_size,
        "classes": classes,
        "roi": roi,
        "search": search if search in ("region", "full") else "region",
    }


def recognizer_live(session: DeviceSession, label: str) -> dict[str, Any]:
    """运行时判定快照：viewed 引擎最近一次判定 + 为什么命中/未命中。

    「预览里明明有框、投屏却未命中」的答案都在这里：`reason` 指出是预览让路、
    结果过期、投票未通过，还是参数/类别对不上。
    """
    session._require_workflow()
    with session.lock:
        engine = session.engine
        graph = engine.graph
        spec = dict(graph.specs.get(label) or {})
        recognizer = graph.recognizers.get(label)
        detections = getattr(engine, "detections", None)
        detection = detections.get(label) if isinstance(detections, dict) else None
        snapshot = session._view_snapshot
        latest = session._latest_frame
        frame_index = int(latest.index) if latest is not None else int(session.index)
        frame_ts = float(latest.ts) if latest is not None else time.time()
        if snapshot is not None and snapshot[0] is engine:
            frame_index = int(snapshot[1])
            frame_ts = float(snapshot[2])
        try:
            vote = int(graph.default("vote", 2))
        except Exception:
            vote = 2
    exists = bool(spec)
    enabled = bool(getattr(recognizer, "enabled", spec.get("enabled", True))) if exists else False
    reason = YOLO_REASON_IDLE
    result_frame = -1
    if isinstance(recognizer, YoloRecognizer):
        reason = str(recognizer.last_reason or YOLO_REASON_IDLE)
        result_frame = int(recognizer.last_result_frame)
    if not exists:
        reason = "not_loaded"
    elif not enabled:
        reason = "disabled"
    state = str(getattr(detection, "state", "idle") or "idle") if detection is not None else "idle"
    score = float(getattr(detection, "score", 0.0) or 0.0) if detection is not None else 0.0
    lag = frame_index - result_frame if result_frame >= 0 and frame_index >= result_frame else -1
    age_ms = max(0.0, (time.time() - frame_ts) * 1000.0)
    return {
        "label": label,
        "exists": exists,
        "enabled": enabled,
        "state": state,
        "score": round(score, 4),
        "reason": reason,
        "frameIndex": frame_index,
        "resultFrame": result_frame,
        "lagFrames": lag,
        "frameAgeMs": round(age_ms, 1),
        "vote": vote,
        "spec": yolo_spec_summary(spec) if exists else None,
    }


def probe_recognizer(session: DeviceSession, label: str) -> dict[str, Any]:
    """按已保存的识别器参数在当前帧同步试跑一次（`recognizer.probe`）。

    参数与运行时一致（threshold/imgsz/tile/classes/roi，iou 固定 0.45），区别只是
    同步等结果、不做投票/时效判断。走预览通道，所以运行时识别会暂停约 3 秒
    （`pausedRuntimeMs` 明确告知界面）。
    """
    session._require_workflow()
    with session.lock:
        spec = dict(session.graph.specs.get(label) or {})
        base_dir = session.graph.base_dir
        source = session.last_frame
        latest = session._latest_frame
    if not spec:
        raise RuntimeError(f"识别器不存在: {label}")
    if str(spec.get("type") or "").strip().lower() != "yolo":
        raise RuntimeError(f"{label} 不是 AI 识别器")
    if source is None or source.size == 0:
        raise RuntimeError("还没有可用画面：先连接设备、等画面出来")
    recognizer = build_recognizer(label, spec, base_dir)
    if not isinstance(recognizer, YoloRecognizer):
        raise RuntimeError(f"{label} 不是 AI 识别器")
    image = source.copy()
    started = time.perf_counter()
    dets, queue_ms, infer_ms = recognizer.detect_sync(image)
    height, width = image.shape[:2]
    frame_index = int(latest.index) if latest is not None else int(session.index)
    frame_age_ms = max(0.0, (time.time() - float(latest.ts)) * 1000.0) if latest is not None else 0.0
    return {
        "label": label,
        "dets": dets,
        "ms": round((time.perf_counter() - started) * 1000, 1),
        "inferMs": round(float(infer_ms), 1),
        "queueMs": round(float(queue_ms), 1),
        "device": YOLO_MANAGER.device,
        "width": int(width),
        "height": int(height),
        "frameIndex": frame_index,
        "frameAgeMs": round(frame_age_ms, 1),
        "pausedRuntimeMs": int(PREVIEW_HOLD_S * 1000),
        "spec": yolo_spec_summary(spec),
    }
