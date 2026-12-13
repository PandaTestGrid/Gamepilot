"""分类器训练的裁片与增强（numpy + cv2，不依赖 torch / torchvision）。

**上下文裁片**：每个框从整帧切出「外扩 50%」的上下文（框宽高的 2 倍），缩放到画布 `(2W, 2H)`
（`W×H` = 模型输入）并缓存成 uint8 BGR。框本身正好占画布中央的 `W×H`。

**取景（view）**：模型输入 = 画布上以框为中心、外扩 `pad`（每边）的窗口，缩放到 `W×H`——和推理时
「从整帧裁框 + 外扩 pad + 缩放」一致。训练时对窗口做抖动（模拟定位器误差）：位移 ±12% 框宽/高、
缩放 0.9–1.1、旋转 ±3°；验证 / `none` 不抖动。

**增强**（只对训练；**无翻转**——点数字形不可镜像；**无色相扰动**——红/黑与大小王靠颜色区分）：
亮度 / 对比度 / gamma / 饱和度；高斯模糊、JPEG 压缩、高斯噪声；边缘截断。
`light` 只保留抖动与亮度/对比度；`none` 全关。给定同一个 `numpy.random.Generator` 状态，结果完全确定。
"""

from __future__ import annotations

from typing import Any

import cv2
import numpy as np

#: 上下文外扩比例（每边，相对框宽高）
CONTEXT = 0.5
SHIFT = 0.12
SCALE_RANGE = (0.9, 1.1)
ROTATION_DEG = 3.0
BRIGHTNESS = 0.25
CONTRAST = 0.25
GAMMA_RANGE = (0.8, 1.25)
SATURATION = 0.2
BLUR_P, BLUR_SIGMA = 0.3, 1.2
JPEG_P, JPEG_QUALITY = 0.2, (50, 95)
NOISE_P, NOISE_SIGMA = 0.2, 4.0
CUT_P, CUT_MAX = 0.3, 0.15

AUGMENT_MODES = ("standard", "light", "none")


def context_patch(frame: np.ndarray, rect: tuple[int, int, int, int], size: tuple[int, int]) -> np.ndarray:
    """从整帧（BGR uint8）切「外扩 50%」的上下文，缩放到 `(2W, 2H)` 画布（越界部分复制边缘）。"""
    width, height = size
    x, y, w, h = rect
    pad_x, pad_y = round(w * CONTEXT), round(h * CONTEXT)
    x0, y0, x1, y1 = x - pad_x, y - pad_y, x + w + pad_x, y + h + pad_y
    frame_h, frame_w = frame.shape[:2]
    left, top = max(0, -x0), max(0, -y0)
    right, bottom = max(0, x1 - frame_w), max(0, y1 - frame_h)
    crop = frame[max(0, y0) : min(frame_h, y1), max(0, x0) : min(frame_w, x1)]
    if crop.size == 0:
        crop = np.zeros((1, 1, 3), dtype=np.uint8)
    if left or top or right or bottom:
        crop = cv2.copyMakeBorder(crop, top, bottom, left, right, cv2.BORDER_REPLICATE)
    return cv2.resize(crop, (2 * width, 2 * height), interpolation=cv2.INTER_AREA)


def _view(
    canvas: np.ndarray,
    size: tuple[int, int],
    pad: float,
    shift: tuple[float, float],
    scale: float,
    angle: float,
) -> np.ndarray:
    """画布 → `W×H` 取景窗（线性插值；窗外复制边缘）。"""
    width, height = size
    canvas_h, canvas_w = canvas.shape[:2]
    # 窗口在画布上的大小：框（W×H）外扩 pad，再按 scale 缩放（scale>1 = 看得更近）
    window_w = width * (1 + 2 * pad) / scale
    window_h = height * (1 + 2 * pad) / scale
    centre = (canvas_w / 2 + shift[0] * width, canvas_h / 2 + shift[1] * height)
    cos, sin = np.cos(np.radians(angle)), np.sin(np.radians(angle))
    sx, sy = window_w / width, window_h / height
    # 输出 (u, v) → 画布：先把输出中心平移到原点、缩放到窗口尺度、旋转，再平移到窗口中心
    matrix = np.array(
        [
            [sx * cos, -sy * sin, centre[0] - (width / 2) * sx * cos + (height / 2) * sy * sin],
            [sx * sin, sy * cos, centre[1] - (width / 2) * sx * sin - (height / 2) * sy * cos],
        ],
        dtype=np.float64,
    )
    return cv2.warpAffine(
        canvas, matrix, (width, height), flags=cv2.INTER_LINEAR | cv2.WARP_INVERSE_MAP, borderMode=cv2.BORDER_REPLICATE
    )

def _photometric(image: np.ndarray, rng: np.random.Generator, *, full: bool) -> np.ndarray:
    value = image.astype(np.float32)
    brightness = 1 + rng.uniform(-BRIGHTNESS, BRIGHTNESS)
    contrast = 1 + rng.uniform(-CONTRAST, CONTRAST)
    value = (value - 127.5) * contrast + 127.5
    value = value * brightness
    if full:
        gamma = rng.uniform(*GAMMA_RANGE)
        value = 255.0 * np.power(np.clip(value, 0, 255) / 255.0, gamma)
        saturation = 1 + rng.uniform(-SATURATION, SATURATION)
        gray = value.mean(axis=2, keepdims=True)
        value = gray + (value - gray) * saturation
    return np.clip(value, 0, 255)


def _degrade(image: np.ndarray, rng: np.random.Generator) -> np.ndarray:
    """模糊 / JPEG / 噪声（输入输出都是 float32 0..255）。"""
    if rng.random() < BLUR_P:
        image = cv2.GaussianBlur(image, (0, 0), float(rng.uniform(0.1, BLUR_SIGMA)))
    if rng.random() < JPEG_P:
        quality = int(rng.integers(JPEG_QUALITY[0], JPEG_QUALITY[1] + 1))
        ok, encoded = cv2.imencode(".jpg", np.clip(image, 0, 255).astype(np.uint8), [int(cv2.IMWRITE_JPEG_QUALITY), quality])
        if ok:
            image = cv2.imdecode(encoded, cv2.IMREAD_COLOR).astype(np.float32)
    if rng.random() < NOISE_P:
        image = image + rng.normal(0.0, float(rng.uniform(0.5, NOISE_SIGMA)), image.shape).astype(np.float32)
    return np.clip(image, 0, 255)


def _edge_cut(image: np.ndarray, rng: np.random.Generator) -> np.ndarray:
    """从一侧切掉 0–15%（用剩余边缘复制填充），模拟框偏小 / 被相邻牌遮挡。"""
    height, width = image.shape[:2]
    side = int(rng.integers(0, 4))
    fraction = float(rng.uniform(0.0, CUT_MAX))
    out = image.copy()
    if side < 2:
        cut = int(width * fraction)
        if cut:
            if side == 0:
                out[:, :cut] = out[:, cut : cut + 1]
            else:
                out[:, width - cut :] = out[:, width - cut - 1 : width - cut]
    else:
        cut = int(height * fraction)
        if cut:
            if side == 2:
                out[:cut] = out[cut : cut + 1]
            else:
                out[height - cut :] = out[height - cut - 1 : height - cut]
    return out


def make_view(
    canvas: np.ndarray,
    size: tuple[int, int],
    pad: float,
    *,
    color: str = "rgb",
    mode: str = "none",
    rng: np.random.Generator | None = None,
) -> np.ndarray:
    """画布 → 模型输入 `float32 [C,H,W]`（0..1，RGB；`color='gray'` 为单通道）。

    `mode='none'` 且没有 rng = 验证/推理等价取景（居中、不抖动、不增强）。
    """
    if mode not in AUGMENT_MODES:
        raise ValueError(f"augment 只能是 {'/'.join(AUGMENT_MODES)}")
    if mode == "none" or rng is None:
        image = _view(canvas, size, pad, (0.0, 0.0), 1.0, 0.0).astype(np.float32)
    else:
        shift = (float(rng.uniform(-SHIFT, SHIFT)), float(rng.uniform(-SHIFT, SHIFT)))
        scale = float(rng.uniform(*SCALE_RANGE))
        angle = float(rng.uniform(-ROTATION_DEG, ROTATION_DEG))
        image = _view(canvas, size, pad, shift, scale, angle).astype(np.float32)
        image = _photometric(image, rng, full=mode == "standard")
        if mode == "standard":
            image = _degrade(image, rng)
            if rng.random() < CUT_P:
                image = _edge_cut(image, rng)
    return to_tensor_array(image, color)


def to_tensor_array(image_bgr: np.ndarray, color: str) -> np.ndarray:
    """BGR（0..255，任意 dtype）→ `float32 [C,H,W]`（0..1）；gray 取通道均值。"""
    value = np.asarray(image_bgr, dtype=np.float32) / 255.0
    if color == "gray":
        return value.mean(axis=2)[None, :, :].astype(np.float32)
    return np.ascontiguousarray(value[:, :, ::-1].transpose(2, 0, 1)).astype(np.float32)


def batch_views(
    canvases: list[np.ndarray],
    indices: Any,
    size: tuple[int, int],
    pad: float,
    *,
    color: str,
    mode: str,
    rng: np.random.Generator | None,
) -> np.ndarray:
    """按下标取一批 → `float32 [N,C,H,W]`。"""
    return np.stack([make_view(canvases[int(i)], size, pad, color=color, mode=mode, rng=rng) for i in indices])
