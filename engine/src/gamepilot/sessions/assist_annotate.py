"""数据标注专用的 YOLOE 辅助标注（独立于运行时 AI 识别）。

边界（见 AGENTS.md「AI 识别交互边界」与本次拆分计划）：
- 只走 `YOLO_ASSIST_POOL`（独立 worker），绝不触碰 `YOLO_MANAGER`（运行时识别）；
- 不依赖 `DeviceSession`：输入是 data URL 形式的目标图与示例框，因此已录制帧也能标注；
- 不读写识别器、不修改 `preview_yolo` 的 previewId 冻结帧缓存。

这里只放纯函数。RPC 入口在 `rpc/assist.py`。
"""

from __future__ import annotations

import hashlib
import logging
import os
import tempfile
import threading
import time
from typing import Any

from ..core.geometry import Rect
from ..core.image_codec import decode_frame_data_url as _decode_frame_data_url
from ..core.image_codec import write_image_file
from ..core.yolo.yolo import YOLO_ASSIST_POOL
from ..core.yolo.yolo_prompts import reference_config, text_prompts

logger = logging.getLogger("gamepilot.assist")

#: 超过这个耗时就把各阶段拆开记一条 warning（正常是几十毫秒）。
SLOW_LOG_MS = 1000.0


def _reference_dir(model: str) -> str:
    """示例参考图的落盘目录（按模型隔离，避免和运行时 `.ai-preview` 混用）。"""
    digest = hashlib.sha256(model.encode("utf-8")).hexdigest()[:12]
    return os.path.join(tempfile.gettempdir(), "gamepilot-assist", digest)


class _ReferenceCache:
    """示例参考图的落盘路径缓存（按 模型+类别+框 签名）。

    数据标注的实时检测每个 tick 都会调用，示例图没变时前端不再重复上传。
    缓存只记录已经成功落盘的路径，路径按图内容哈希命名，所以内容变化会得到新路径。
    """

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._paths: dict[tuple[str, str, tuple[float, ...]], str] = {}

    def remember(self, model: str, label: str, rect: tuple[float, ...], path: str) -> None:
        with self._lock:
            self._paths[(model, label, rect)] = path

    def lookup(self, model: str, label: str, rect: tuple[float, ...]) -> str | None:
        with self._lock:
            path = self._paths.get((model, label, rect))
        return path if path and os.path.exists(path) else None


_REFERENCES = _ReferenceCache()


#: 每个类别最多用多少个示例框参与视觉提示。
#: worker 对同一类别的向量取平均，几十个框和几个框的结果几乎一致；但每个框都要
#: 单独跑一次 VPE（内部 deepcopy 模型），实测约 0.09s/框：254 个示例就是 24 秒。
#: 数据集里几千个标注全当示例时，启动就卡在这里。
MAX_EXAMPLES_PER_LABEL = 8


def _select_examples(examples: list[dict[str, Any]]) -> set[int]:
    """按类别挑出参与视觉提示的示例下标（每类最多 `MAX_EXAMPLES_PER_LABEL` 个）。

    超出上限时均匀抽样，保证跨帧的示例都能覆盖到，而不是只取排在前面的几个。
    """
    grouped: dict[str, list[int]] = {}
    for index, item in enumerate(examples):
        rect = item.get("rect")
        if not isinstance(rect, (list, tuple)) or len(rect) != 4:
            continue
        grouped.setdefault(str(item.get("label") or "目标"), []).append(index)
    selected: set[int] = set()
    for indices in grouped.values():
        if len(indices) <= MAX_EXAMPLES_PER_LABEL:
            selected.update(indices)
            continue
        step = len(indices) / MAX_EXAMPLES_PER_LABEL
        selected.update(indices[int(position * step)] for position in range(MAX_EXAMPLES_PER_LABEL))
    return selected


def _prepare_examples(examples: list[dict[str, Any]], model: str, target: str) -> list[dict[str, Any]]:
    """把示例框落成参考图文件。

    - 带 `image`：落盘（内容哈希命名）并记入缓存；
    - 不带 `image`：只能复用缓存里同一示例的上次图；找不到就报错。
      绝不退回目标帧——那会把示例框内容错配到整帧，结果不可信。
    """
    os.makedirs(target, exist_ok=True)
    prepared: list[dict[str, Any]] = []
    selected = _select_examples(examples)
    for index, item in enumerate(examples):
        if index not in selected:
            continue
        rect = item.get("rect")
        if not isinstance(rect, (list, tuple)) or len(rect) != 4:
            continue
        label = str(item.get("label") or "目标")
        rect_key = tuple(float(v) for v in rect)
        reference = _decode_frame_data_url(item.get("image"))
        if reference is None:
            path = _REFERENCES.lookup(model, label, rect_key)
            if path is None:
                raise RuntimeError("示例参考图缺失，请重新框选示例")
        else:
            # 内容哈希命名：文件名不能带「第几个示例」这类位置信息，否则预热和正式标注
            # 挑的是不同下标时，同一批示例会落成不同路径 → worker 配置 key 不命中，
            # 每次开始检测都要重建一遍视觉向量（几秒）。
            digest = hashlib.sha256(reference.tobytes() + str(reference.shape).encode("ascii")).hexdigest()[:16]
            path = os.path.join(target, f"{digest}.png")
            if not os.path.exists(path):
                try:
                    write_image_file(path, reference)
                except OSError as error:
                    raise RuntimeError(f"辅助标注参考图保存失败：{path}（{error}）") from error
            _REFERENCES.remember(model, label, rect_key, path)
        prepared.append({"path": path, "rect": [float(v) for v in rect], "label": label})
    return prepared


def prepare(model: str, examples: list[dict[str, Any]], prompts_input: list[dict[str, str]] | None = None) -> list[dict[str, Any]]:
    """校验模型并把示例落成参考图（预热与标注共用同一套裁剪/缓存规则）。"""
    clean, _signature = YOLO_ASSIST_POOL.validate_model(model)
    prepared = _prepare_examples(examples, clean, _reference_dir(clean))
    prepared.extend(reference_config(text_prompts(prompts_input)))
    return prepared


def _parse_roi(roi: object) -> Rect:
    try:
        region = Rect.parse(roi).clamp()
    except (TypeError, ValueError, KeyError):
        raise RuntimeError("ROI 必须是 [x, y, w, h] 数组") from None
    if region.w <= 0 or region.h <= 0:
        raise RuntimeError("ROI 搜索区域为空")
    return region


def _center_inside(box: object, x0: float, y0: float, rw: float, rh: float) -> bool:
    if not isinstance(box, list) or len(box) != 4:
        return False
    cx = (float(box[0]) + float(box[2])) / 2
    cy = (float(box[1]) + float(box[3])) / 2
    return x0 <= cx <= x0 + rw and y0 <= cy <= y0 + rh


def annotate_frame(
    *,
    model: str,
    target_image: str,
    target_id: str,
    examples: list[dict[str, Any]],
    conf: float = 0.3,
    iou: float = 0.45,
    imgsz: int = 640,
    tile: bool = False,
    tile_size: int = 640,
    tile_overlap: float = 0.2,
    prompts_input: list[dict[str, str]] | None = None,
    roi: list[float] | tuple[float, float, float, float] | None = None,
) -> dict[str, Any]:
    """对一张目标图跑一次 YOLOE 视觉提示检测（同步，单 worker 串行）。

    返回 `{targetId, dets, width, height, ms, inferMs, queueMs, device}`，
    `targetId` 原样回传，供前端确认结果对应的是哪一帧。
    """
    started = time.perf_counter()
    clean, _signature = YOLO_ASSIST_POOL.validate_model(model)
    frame = _decode_frame_data_url(target_image)
    if frame is None:
        raise ValueError("targetImage 无法解码为图片")
    decoded_at = time.perf_counter()
    prompts = text_prompts(prompts_input)
    region = _parse_roi(roi) if roi is not None else None  # 先校验，避免白跑一次推理
    prepared = _prepare_examples(examples, clean, _reference_dir(clean))
    prepared.extend(reference_config(prompts))
    if not prepared:
        raise RuntimeError("先框一个示例或填写文字类别再开始标注")
    prepared_at = time.perf_counter()
    with YOLO_ASSIST_POOL.lease(clean) as manager:
        dets, queue_ms, infer_ms = manager.preview(
            frame,
            prepared,
            conf=float(conf),
            iou=float(iou),
            imgsz=int(imgsz),
            tile=bool(tile),
            tile_size=int(tile_size),
            tile_overlap=float(tile_overlap),
        )
        device = manager.device
    inferred_at = time.perf_counter()
    height, width = frame.shape[:2]
    # 与 preview_yolo 同口径：只保留示例/文字提示里的类别（模型可能输出词表外的标签）。
    allowed = {item["label"] for item in prepared}
    dets = [det for det in dets if det.get("class") in allowed]
    # ROI：推理仍是整帧（示例框是整帧归一化坐标），结果按框中心点过滤。
    if region is not None:
        x0, y0, rw, rh = region.to_pixels((width, height))
        dets = [det for det in dets if _center_inside(det.get("bbox"), x0, y0, rw, rh)]
    total_ms = (inferred_at - started) * 1000
    if total_ms >= SLOW_LOG_MS:
        # 慢请求留现场：到底是「传帧」贵、「落示例图」贵，还是「worker 重建类向量」贵。
        logger.warning(
            "assist.annotate 慢: 总 %.0fms = 解码 %.0f + 示例 %.0f(%d个) + 预览 %.0f"
            "（其中推理 %.0f / 排队 %.0f，其余 %.0f 为 worker 配置）",
            total_ms,
            (decoded_at - started) * 1000,
            (prepared_at - decoded_at) * 1000,
            len(prepared),
            (inferred_at - prepared_at) * 1000,
            infer_ms,
            queue_ms,
            max(0.0, (inferred_at - prepared_at) * 1000 - infer_ms - queue_ms),
        )
    return {
        "targetId": target_id,
        "dets": dets,
        "width": int(width),
        "height": int(height),
        "ms": round((time.perf_counter() - started) * 1000, 1),
        "inferMs": round(infer_ms, 1),
        "queueMs": round(queue_ms, 1),
        "device": device,
    }
