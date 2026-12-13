"""单目深度估计：把一张 2D 截图变成相对深度图（导航深度预览与避障判定用）。

模型是用户导入的 `.onnx`（Depth Anything 一类），放在 `<config_dir>/components/depth`，
可用 `GAMEPILOT_DEPTH_MODEL_DIR` 覆盖；两者都没有时回退仓库自带的
`src/gamepilot/assets/depth`（仅开发态存在，导入也写到实际生效的那个目录）。
输出值是归一化后的相对视差：1 = 最近，0 = 最远。
"""

from __future__ import annotations

import base64
import importlib
import importlib.util
import os
import shutil
import threading
from pathlib import Path
from typing import Any

import cv2
import numpy as np

from ..config import config_dir

MODEL_DIR_ENV = "GAMEPILOT_DEPTH_MODEL_DIR"
DEFAULT_INPUT_SIZE = 518
MEAN = np.array([0.485, 0.456, 0.406], dtype=np.float32)
STD = np.array([0.229, 0.224, 0.225], dtype=np.float32)

_SESSIONS: dict[tuple[str, str], Any] = {}
_SESSIONS_LOCK = threading.Lock()


def bundled_model_dir() -> str:
    """开发态回退：仓库自带的 `src/gamepilot/assets/depth`（发布包不带这个目录）。"""
    return str(Path(__file__).resolve().parent.parent / "assets" / "depth")


def _has_onnx(directory: str) -> bool:
    try:
        return any(name.lower().endswith(".onnx") for name in os.listdir(directory))
    except OSError:
        return False


def model_dir() -> str:
    override = os.environ.get(MODEL_DIR_ENV)
    if override:
        return os.path.abspath(os.path.expanduser(override))
    installed = os.path.join(config_dir(), "components", "depth")
    # 用户自己导入过模型就以配置目录为准；空着才用仓库自带的那份。
    if _has_onnx(installed):
        return installed
    bundled = bundled_model_dir()
    return bundled if _has_onnx(bundled) else installed


def list_models() -> list[str]:
    root = model_dir()
    if not os.path.isdir(root):
        return []
    return sorted(
        name for name in os.listdir(root) if name.lower().endswith(".onnx") and os.path.isfile(os.path.join(root, name))
    )


def import_model(path: str | Path) -> str:
    source = Path(path).expanduser()
    if source.suffix.lower() != ".onnx":
        raise ValueError(f"深度模型必须是 .onnx 文件: {source}")
    if not source.is_file():
        raise ValueError(f"深度模型文件不存在: {source}")
    target_dir = model_dir()
    os.makedirs(target_dir, exist_ok=True)
    target = os.path.join(target_dir, source.name)
    if os.path.abspath(target) != os.path.abspath(source):
        shutil.copyfile(source, target)
    return source.name


def _runtime_available() -> bool:
    return importlib.util.find_spec("onnxruntime") is not None


def status() -> dict[str, Any]:
    models = list_models()
    preferred = "depth-anything-v2-small.onnx"
    model = preferred if preferred in models else (models[0] if models else None)
    return {"available": _runtime_available(), "models": models, "model": model}


def _decode_image(image: Any) -> np.ndarray:
    if not isinstance(image, str) or not image.startswith("data:image/") or ";base64," not in image:
        raise ValueError("image 必须是有效图片 data URL")
    try:
        raw = base64.b64decode(image.partition(",")[2], validate=True)
        decoded = cv2.imdecode(np.frombuffer(raw, dtype=np.uint8), cv2.IMREAD_COLOR)
    except (ValueError, cv2.error):
        decoded = None
    if decoded is None:
        raise ValueError("image 无法解码")
    return decoded


def _resolve_model(model: str | None) -> tuple[str, str]:
    if model is not None:
        if not model or "/" in model or "\\" in model or os.sep in model or model in (".", ".."):
            raise ValueError(f"深度模型名非法: {model}")
        path = os.path.join(model_dir(), model)
        if not os.path.isfile(path):
            raise ValueError(f"没有这个深度模型: {model}")
        return model, path
    models = list_models()
    if not models:
        raise RuntimeError("还没有深度模型：先导入 .onnx 深度模型（如 Depth Anything V2 Small）")
    preferred = "depth-anything-v2-small.onnx"
    name = preferred if preferred in models else models[0]
    return name, os.path.join(model_dir(), name)


def validate_backend(backend: Any) -> str:
    if not isinstance(backend, str) or backend not in ("cpu", "gpu", "auto"):
        raise ValueError("backend 必须是 cpu、gpu 或 auto")
    return backend


def _load_session(path: str, backend: str = "cpu") -> Any:
    validate_backend(backend)
    try:
        ort = importlib.import_module("onnxruntime")
    except ImportError as error:
        raise RuntimeError("深度估计需要 onnxruntime") from error
    # Depth is background work: ORT defaults can occupy every CPU core and spin
    # between operators, starving video decode/capture even with serial requests.
    options = ort.SessionOptions()
    options.intra_op_num_threads = 2
    options.inter_op_num_threads = 1
    options.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
    options.add_session_config_entry("session.intra_op.allow_spinning", "0")
    options.add_session_config_entry("session.inter_op.allow_spinning", "0")
    if backend == "cpu":
        return ort.InferenceSession(path, sess_options=options, providers=["CPUExecutionProvider"])
    available = ort.get_available_providers()
    provider = next((name for name in ("CUDAExecutionProvider", "DmlExecutionProvider") if name in available), None)
    if provider is None:
        if backend == "auto":
            return ort.InferenceSession(path, sess_options=options, providers=["CPUExecutionProvider"])
        raise RuntimeError("GPU 深度推理不可用：需要 CUDA 或 DirectML 版 onnxruntime")
    if provider == "DmlExecutionProvider":
        options.enable_mem_pattern = False
    try:
        session = ort.InferenceSession(path, sess_options=options, providers=[provider, "CPUExecutionProvider"])
        actual = session.get_providers()
        if not actual or actual[0] != provider:
            if backend == "auto":
                return ort.InferenceSession(path, sess_options=options, providers=["CPUExecutionProvider"])
            raise RuntimeError(f"GPU 深度推理启动失败：请求 {provider}，实际 {actual}；不允许回退 CPU")
        session.disable_fallback()
        return session
    except Exception:
        if backend == "auto":
            return ort.InferenceSession(path, sess_options=options, providers=["CPUExecutionProvider"])
        raise


def _session_for(path: str, backend: str = "cpu") -> Any:
    validate_backend(backend)
    key = (backend, path)
    with _SESSIONS_LOCK:
        session = _SESSIONS.get(key)
        if session is None:
            # Keep only one model/backend allocation; switching releases old GPU memory.
            _SESSIONS.clear()
            session = _load_session(path) if backend == "cpu" else _load_session(path, backend)
            _SESSIONS[key] = session
        return session


def _input_size(shape: Any) -> tuple[int, int]:
    dims = list(shape) if shape is not None else []
    if len(dims) == 4:
        height, width = dims[2], dims[3]
        if isinstance(height, int) and isinstance(width, int) and height > 0 and width > 0:
            return height, width
    return DEFAULT_INPUT_SIZE, DEFAULT_INPUT_SIZE


def _preprocess(image: np.ndarray, height: int, width: int) -> np.ndarray:
    rgb = cv2.cvtColor(image, cv2.COLOR_BGR2RGB)
    resized = cv2.resize(rgb, (width, height), interpolation=cv2.INTER_CUBIC)
    normalized = (resized.astype(np.float32) / 255.0 - MEAN) / STD
    return np.ascontiguousarray(normalized.transpose(2, 0, 1)[np.newaxis], dtype=np.float32)


def _normalize(depth: np.ndarray) -> np.ndarray:
    depth = np.where(np.isfinite(depth), depth, 0.0).astype(np.float32)
    low, high = float(depth.min()), float(depth.max())
    if high - low <= 0:
        return np.zeros_like(depth, dtype=np.float32)
    result = (depth - low) / (high - low)
    return np.where(np.isfinite(result), result, 0.0).astype(np.float32)


def validate_output_format(output_format: Any) -> str:
    if not isinstance(output_format, str) or output_format not in ("float32", "png", "both"):
        raise ValueError("outputFormat 必须是 float32、png 或 both")
    return output_format


def estimate(image: str, model: str | None = None, max_width: int = 320, input_size: int | None = None,
             backend: str = "cpu", output_format: str = "float32", avoidance: dict[str, Any] | None = None) -> dict[str, Any]:
    if avoidance is not None:
        from .depth_avoidance import validate_config

        avoidance = validate_config(avoidance)
    validate_output_format(output_format)
    validate_backend(backend)
    if backend == "cpu" and model is None and input_size is not None and "depth-anything-v2-small-int8.onnx" in list_models():
        model = "depth-anything-v2-small-int8.onnx"
    if backend == "gpu" and model is None:
        models = [name for name in list_models() if "int8" not in name.lower() and "quant" not in name.lower()]
        preferred = "depth-anything-v2-small.onnx"
        if not models:
            raise RuntimeError("GPU 深度推理需要未量化的 ONNX 模型")
        model = preferred if preferred in models else models[0]
    frame = _decode_image(image)
    name, path = _resolve_model(model)
    session = _session_for(path, backend)
    provider = "CPUExecutionProvider" if backend == "cpu" else session.get_providers()[0]
    orig_h, orig_w = frame.shape[:2]

    first_input = session.get_inputs()[0]
    shape = getattr(first_input, "shape", None)
    in_h, in_w = _input_size(shape)
    if input_size is not None:
        if isinstance(input_size, bool) or not isinstance(input_size, int) or input_size < 196 or input_size > 518 or input_size % 14:
            raise ValueError("inputSize 必须是 196..518 范围内的 14 的倍数")
        # Static exports retain their declared tensor size; dynamic Small supports 280px preview.
        if shape and len(shape) == 4 and not isinstance(shape[2], int) and not isinstance(shape[3], int):
            in_h = in_w = input_size
    outputs = session.run(None, {first_input.name: _preprocess(frame, in_h, in_w)})
    raw = np.asarray(outputs[0], dtype=np.float32).squeeze()
    if raw.ndim != 2:
        raise RuntimeError(f"深度模型输出形状不对: {list(np.asarray(outputs[0]).shape)}")

    out_w = min(max(16, min(1024, int(max_width))), orig_w)
    out_h = max(1, round(out_w * orig_h / orig_w))
    resized = cv2.resize(raw, (out_w, out_h), interpolation=cv2.INTER_LINEAR)
    depth = _normalize(resized).astype("<f4")
    pixels: dict[str, Any] = {}
    if output_format in ("png", "both"):
        from .depth_regions import relative_regions

        ok, encoded = cv2.imencode(".png", (depth * 255).astype(np.uint8))
        if not ok:
            raise RuntimeError("深度 PNG 编码失败")
        pixels.update({"image": "data:image/png;base64," + base64.b64encode(encoded.tobytes()).decode("ascii"),
                       "regions": relative_regions(depth)})
        if avoidance is not None:
            from .depth_avoidance import analyze_with_image

            # Rendering sanitizes nonfinite/flat model output for a valid PNG;
            # those pixels must not become apparent free space in analysis.
            analysis_depth = depth.copy()
            finite = np.isfinite(resized)
            analysis_depth[~finite] = np.nan
            if not np.any(finite) or np.ptp(resized[finite]) <= 0:
                analysis_depth[:] = np.nan
            pixels["avoidance"], overlay = analyze_with_image(analysis_depth, avoidance)
            ok, encoded = cv2.imencode(".png", overlay)
            if not ok:
                raise RuntimeError("避障 PNG 编码失败")
            pixels["avoidanceImage"] = "data:image/png;base64," + base64.b64encode(encoded.tobytes()).decode("ascii")
    # "both" is for callers that need the raw depth for planning AND the preview image.
    if output_format in ("float32", "both"):
        pixels["depth"] = base64.b64encode(depth.tobytes(order="C")).decode("ascii")
    return {
        "width": int(out_w),
        "height": int(out_h),
        **pixels,
        "model": name,
        "backend": backend,
        "provider": provider,
        "imageWidth": int(orig_w),
        "imageHeight": int(orig_h),
    }
