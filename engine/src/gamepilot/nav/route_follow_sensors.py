"""One frame -> depth (+ avoidance analysis) and a segmentation mask, fetched in parallel."""
from __future__ import annotations

import base64
import time
from collections.abc import Callable
from concurrent.futures import Executor
from dataclasses import dataclass
from typing import Any

import cv2
import numpy as np

# Segmentation resizes its input anyway; sending the full frame only costs encode time.
SEGMENTATION_MAX_WIDTH = 640


@dataclass(frozen=True)
class Sensed:
    depth: np.ndarray          # float32 [h, w], 0..1, 1 = nearest
    analysis: dict[str, Any]   # depth_avoidance summary (left/center/right/decision/reason)
    depth_image: str           # grayscale PNG data URL, for display
    avoidance_image: str       # near/warning overlay PNG data URL, for display
    rgba: np.ndarray           # uint8 [H, W, 4], R,G,B,A (A=0 unknown)
    classes: list[dict[str, Any]]
    depth_ms: float = 0.0          # wall time of the depth call, for the UI
    segmentation_ms: float = 0.0   # the worker's own compute time for segmentation
    segmentation_wait_ms: float = 0.0  # wall time beyond that: queued behind another user of the single worker


Sense = Callable[[np.ndarray], Sensed]


def _jpeg_url(image: np.ndarray) -> str:
    ok, encoded = cv2.imencode(".jpg", image, [cv2.IMWRITE_JPEG_QUALITY, 85])
    if not ok:
        raise ValueError("画面编码失败")
    return "data:image/jpeg;base64," + base64.b64encode(encoded).decode("ascii")


def _decode_depth(reply: dict[str, Any]) -> np.ndarray:
    width, height = int(reply["width"]), int(reply["height"])
    values = np.frombuffer(base64.b64decode(reply["depth"]), dtype="<f4")
    if values.size != width * height:
        raise ValueError("深度图尺寸与数据不符")
    return values.reshape(height, width).astype(np.float32)


def _decode_mask(url: str) -> np.ndarray:
    raw = base64.b64decode(url.partition(",")[2])
    bgra = cv2.imdecode(np.frombuffer(raw, np.uint8), cv2.IMREAD_UNCHANGED)
    if bgra is None or bgra.ndim != 3 or bgra.shape[2] != 4:
        raise ValueError("分割掩码无法解码")
    return cv2.cvtColor(bgra, cv2.COLOR_BGRA2RGBA)


def make_sense(pool: Executor, *, backend: str, avoidance: dict[str, Any], segmentation: dict[str, Any] | None,
               target_id: str) -> Sense:
    """Bind the run's static configuration; the returned callable takes one BGR frame.

    Without a segmentation template (geometry ground source) the segmentation model is never called;
    the mask is then an all-unknown placeholder at depth size that the planner step replaces.
    """
    from ..core import depth_worker
    from ..core.segmentation import service

    def run_depth(image: np.ndarray) -> dict[str, Any]:
        # "both": raw depth for the planner and the avoidance analysis in one inference.
        return depth_worker.estimate_isolated(_jpeg_url(image), input_size=280, max_width=256,
                                              output_format="both", backend=backend, avoidance=avoidance)

    def run_segmentation(image: np.ndarray) -> dict[str, Any]:
        assert segmentation is not None
        height, width = image.shape[:2]
        if width > SEGMENTATION_MAX_WIDTH:
            image = cv2.resize(image, (SEGMENTATION_MAX_WIDTH, max(1, round(height * SEGMENTATION_MAX_WIDTH / width))),
                               interpolation=cv2.INTER_AREA)
        return service.estimate({**segmentation, "image": _jpeg_url(image), "targetId": target_id})

    def timed(call: Callable[[np.ndarray], dict[str, Any]], image: np.ndarray) -> tuple[dict[str, Any], float]:
        started = time.perf_counter()
        reply = call(image)
        return reply, (time.perf_counter() - started) * 1000

    def sense(image: np.ndarray) -> Sensed:
        depth_future = pool.submit(timed, run_depth, image)
        mask_future = pool.submit(timed, run_segmentation, image) if segmentation is not None else None
        # Both are always awaited so neither worker is left holding the other's frame.
        depth_error = mask_error = None
        depth_reply = mask_reply = None
        try:
            depth_reply = depth_future.result()
        except Exception as error:
            depth_error = error
        try:
            mask_reply = mask_future.result() if mask_future is not None else None
        except Exception as error:
            mask_error = error
        if depth_error is not None:
            raise depth_error
        if mask_error is not None:
            raise mask_error
        assert depth_reply is not None
        depth_reply, depth_ms = depth_reply
        analysis = depth_reply.get("avoidance")
        if not isinstance(analysis, dict):
            raise ValueError("深度未返回避障分析")
        depth = _decode_depth(depth_reply)
        if mask_reply is None:
            unknown = np.zeros((*depth.shape, 4), np.uint8)
            return Sensed(depth=depth, analysis=analysis, depth_image=depth_reply["image"],
                          avoidance_image=depth_reply["avoidanceImage"], rgba=unknown, classes=[], depth_ms=depth_ms)
        mask_reply, segmentation_wall_ms = mask_reply
        # The worker reports its own compute time; whatever the call took beyond it was waiting for the
        # single segmentation worker (e.g. behind the preview pane). Showing the wall time as "the
        # model's speed" made a 70 ms model look like 200 ms.
        segmentation_ms = min(float(mask_reply.get("ms", segmentation_wall_ms)), segmentation_wall_ms)
        return Sensed(depth=depth, analysis=analysis,
                      depth_image=depth_reply["image"], avoidance_image=depth_reply["avoidanceImage"],
                      rgba=_decode_mask(mask_reply["maskImage"]), classes=list(mask_reply["classes"]),
                      depth_ms=depth_ms, segmentation_ms=segmentation_ms,
                      segmentation_wait_ms=max(0.0, segmentation_wall_ms - segmentation_ms))

    return sense
