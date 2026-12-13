"""斗地主「轮到谁」：找画面上的倒计时闹钟（金橙色的圆，里面是白色倒计时数字）。

闹钟永远停在正在行动的人旁边，所以它出现在哪个位置就是轮到谁：
- self：画面下方中间（我的操作条旁）；
- left：画面左侧玩家旁；
- right：画面右侧玩家旁。

只在窗口里找：用户在画面上标出的闹钟区域（归一化坐标，id 是 self / up / down）；没标就用内置的三个小窗口（按画面宽高换算，不依赖分辨率）。窗口里要同时满足：
金橙色（倒计时到最后几秒变红）的圆形色块、大小合适、圆心有白色数字、下缘几乎没有白色（排除带白字的「地主」头盔、金币等图标）。
没有闹钟（发牌、结算、动画中）返回 None；同时在两个以上位置看到就不猜，也返回 None。
纯函数，不碰设备与状态；调用方负责把 left / right 对应到上家 / 下家。
"""

from __future__ import annotations

from dataclasses import dataclass

import cv2
import numpy as np

# 窗口（x0, y0, x1, y1），以 1920×864 画面为基准，运行时按真实宽高等比换算。
_REF_W, _REF_H = 1920.0, 864.0
_WINDOWS: dict[str, tuple[float, float, float, float]] = {
    "self": (700, 380, 980, 590),
    "left": (520, 190, 730, 450),
    "right": (1090, 190, 1400, 450),
}
# 颜色范围（HSV）：严格的金橙色、宽松的浅金色（浅色皮肤上的闹钟饱和度低）、红色（倒计时将尽）。
_ORANGE_STRICT = ((8, 110, 160), (30, 255, 255))
_ORANGE_LENIENT = ((10, 55, 170), (28, 255, 255))
_RED_LOW = ((0, 150, 150), (7, 255, 255))
_RED_HIGH = ((172, 150, 150), (180, 255, 255))


@dataclass(frozen=True)
class TurnClock:
    seat: str  # 用户标的区域：self / up / down；内置窗口：self / left / right
    source: str  # regions = 用户标的区域，default = 内置窗口
    x: int
    y: int
    width: int
    height: int
    score: float  # 圆心白色数字所占比例，越大越像闹钟


def _masks(hsv: np.ndarray, kernel: int) -> list[np.ndarray]:
    red = cv2.bitwise_or(cv2.inRange(hsv, *_RED_LOW), cv2.inRange(hsv, *_RED_HIGH))
    morph = np.ones((kernel, kernel), np.uint8)
    out = []
    for orange in (cv2.inRange(hsv, *_ORANGE_STRICT), cv2.inRange(hsv, *_ORANGE_LENIENT)):
        out.append(cv2.morphologyEx(cv2.bitwise_or(orange, red), cv2.MORPH_CLOSE, morph))
    return out


def _candidate(frame: np.ndarray, hsv: np.ndarray, mask: np.ndarray, box: tuple[int, int, int, int], scale: float):
    x0, y0, x1, y1 = box
    contours, _ = cv2.findContours(mask[y0:y1, x0:x1], cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    best = None
    for contour in contours:
        x, y, w, h = cv2.boundingRect(contour)
        if not (55 * scale <= w <= 115 * scale and 55 * scale <= h <= 130 * scale):
            continue
        if not 0.55 <= cv2.contourArea(contour) / (w * h) <= 0.95:
            continue
        near = hsv[y0 + y : y0 + y + h, x0 + x : x0 + x + w]
        pure = frame[y0 + y : y0 + y + h, x0 + x : x0 + x + w].min(axis=2) > 200
        # 圆心的数字：浅色闹钟的数字是奶白色（近白）；下缘必须几乎没有纯白（排除带白字的头盔、金币等），亮背景不算
        soft = (near[:, :, 1] < 60) & (near[:, :, 2] > 205)
        centre = float(soft[int(h * 0.3) : int(h * 0.7), int(w * 0.25) : int(w * 0.75)].mean())
        lower = float(pure[int(h * 0.72) :, :].mean())
        if centre >= 0.05 and lower < 0.10 and (best is None or centre > best[4]):
            best = (x0 + x, y0 + y, w, h, centre)
    return best


def detect_turn_clock(
    frame: np.ndarray, windows: dict[str, tuple[float, float, float, float]] | None = None
) -> TurnClock | None:
    """在 BGR 画面里找闹钟；没有或分不清是哪个位置返回 None。

    `windows` 是用户标的区域 `{id: (x, y, 宽, 高)}`（归一化 0~1）；不传或为空就用内置窗口。
    """
    height, width = frame.shape[:2]
    scale = width / _REF_W
    kernel = max(3, int(9 * scale)) | 1
    hsv = cv2.cvtColor(frame, cv2.COLOR_BGR2HSV)
    masks = _masks(hsv, kernel)
    marked = bool(windows)
    if windows:
        boxes = {
            seat: (int(x * width), int(y * height), int((x + w) * width), int((y + h) * height))
            for seat, (x, y, w, h) in windows.items()
        }
    else:
        boxes = {
            seat: (int(x0 / _REF_W * width), int(y0 / _REF_H * height), int(x1 / _REF_W * width), int(y1 / _REF_H * height))
            for seat, (x0, y0, x1, y1) in _WINDOWS.items()
        }
    found: dict[str, tuple[int, tuple[int, int, int, int, float]]] = {}
    for seat, box in boxes.items():
        for rank, mask in enumerate(masks):
            hit = _candidate(frame, hsv, mask, box, scale)
            if hit:
                found[seat] = (rank, hit)
                break
    if not found:
        return None
    # 几个位置都有像闹钟的东西：只认颜色最严格的那个（宽松颜色更容易把别的图标当成闹钟）；同样严格就分不清，不猜。
    strictest = min(rank for rank, _ in found.values())
    best = [(seat, hit) for seat, (rank, hit) in found.items() if rank == strictest]
    if len(best) != 1:
        return None
    seat, (x, y, w, h, score) = best[0]
    return TurnClock(
        seat=seat, source="regions" if marked else "default", x=x, y=y, width=w, height=h, score=round(score, 3)
    )
