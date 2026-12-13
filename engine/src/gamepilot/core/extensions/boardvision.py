"""棋盘识别（五子棋 15 线 / 围棋 19·13·9 线）：纯传统视觉（numpy + cv2），不依赖训练模型。

输入手机截图（BGR），输出 N×N 棋盘（'.' 空，'x' 黑，'o' 白）、交叉点网格 (x0, y0, dx, dy)（归一化）与棋子数。
线数 N 是参数：`recognize_board(frame, lines=(15,))` 只认一种线数（五子棋，行为与旧版完全一致）；
`lines=(19, 13, 9)` 时自动在多个线数里选（围棋）。gomokuvision.py / govision.py 是对它的薄封装。

流程
----
1. 细线图：灰度图做 CLOSE_SIZE 闭运算（填掉细暗线）再与原图相减，得到「比周围暗的细结构」（网格线、文字、
   星位点），减去 NOISE_FLOOR 后分别做水平/垂直开运算，只留不短于 RUN_LENGTH 的直线段。
2. 周期定位：细线图沿行/列求和成 1-D 投影，找峰；用「两个峰 + 间隔数 → 格距」枚举 N 线梳子假设，
   打分 = N 条线上的峰值和 - MID_PENALTY × 线间中点响应。先用全图投影出候选，再用候选棋盘的宽/高范围重算
   投影（去掉上下 UI 的干扰）补充候选；每个候选对每条线做亚像素峰值 + 稳健线性回归，得到 x0、dx、y0、dy。
3. 二维验证：沿每条候选网格线统计线段强度，要求水平/垂直各至少 min_lines(N) 条清晰可见、格距近似正方形、
   整个棋盘在画面内；首尾两条线必须在格网之外「停住」（UI 分割线、棋盘外框不算线，否则会错位一格）；
   候选之间用统一的参考强度比较，缺线不得分。
4. 线数选择（lines 不止一个时）：每个线数先看一维投影上的最佳梳子质量（清晰线得分 - ABSENT_PENALTY × 缺线数），
   质量 ≤ 0（梳子大半落在没有线的地方）的线数直接淘汰（不能按质量排名：棋子盖住线后，大线数的质量会低于
   落在空旷区的小线数子梳子）；其余线数各自做二维验证，所有通过的候选放在一起，
   用「各线清晰度得分之和 - ABSENT_PENALTY × 缺线数」选最高的。13 路棋盘上摆 19 路梳子会有 6 条线落空、
   19 路棋盘上摆 13/9 路梳子会在末端「没停住」或落在隔线上，都会输给真实线数。
5. 分类：每个交叉点取半径 DISK_RADIUS 格的圆盘，用周围 4×4 个格心（棋子盖不到）估计局部木色亮度；
   圆盘大部分像素明显更暗 → 黑子（星位点只有几个像素，占不到 BLACK_FRACTION）；否则看交叉点四条「臂」上有没有
   网格线（空点有线，棋子会盖住线）→ 空；没有线且比木色亮 → 白子；比木色亮很多则无论有没有线都是白子；
   一条臂也没有线（BARE_ARMS）时，浅色底上白子不比底色亮也认白子（靠「线被盖住」而不是亮度，仅多线数模式）。
   红色标记（最后一手）像素不参与统计，标记占比足够大时说明这里一定有棋子，由剩余像素的中位数定黑白。
6. 备选：只认一种线数、且网格线整体失败时，用黑子斑块（距离变换峰值 + 圆度）拟合格距/相位，再在木色外框里把
   N 条线居中摆放。这条路径依赖黑子数量与对称的边距，精度低于线条路径；线数未知（围棋）时不启用。

阈值常量（单位：像素 / 灰度级 / 倍数）
-----------------------------------
- WORK_PIXELS             工作图像素上限，超过则等比缩小（结果归一化，不受影响）。
- CLOSE_SIZE              闭运算核边长，必须大于最粗线宽。
- NOISE_FLOOR             细线图噪声底：暗度低于此值视为噪声/木纹。
- RUN_LENGTH              开运算线段最小长度：更短的暗结构（文字、星位点）被丢弃。
- MIN_SPACING             最小格距；MIN_BOARD_FRACTION 棋盘至少占短边的比例。
- MAX_SKEW                水平/垂直格距允许的相对差（屏幕缩放/截图可能略有非等比）。
- PROFILE_SIGMA           投影平滑的高斯 σ（像素）；MIN_PEAK_GAP 峰之间的最小间隔。
- REF_RANK_FRACTION / PEAK_CAP  投影按「第 round(N × REF_RANK_FRACTION) 高的峰」归一化（15 线 → 第 7），
  单点最多记 PEAK_CAP，防止 UI 强线主导。
- PEAK_FLOOR / PEAK_LIMIT 参与假设枚举的峰的最低高度（相对参考峰）与最大个数。
- MID_PENALTY             梳子打分里线间中点响应的惩罚系数（压制半格/倍格谐波假设）。
- MIN_LINE_FRACTION / MIN_LINES_FLOOR  每个方向至少要有 max(MIN_LINES_FLOOR, round(N × MIN_LINE_FRACTION))
  条清晰网格线（棋子会盖住一部分；15 线 → 9）。
- LINE_PRESENT            一条线的平均强度须达到参考线强度（70 分位）的这个比例才算「可见」。
- LINE_OVERRUN            首尾线在格网两端之外仍延伸（强度 > 此比例 × 线内强度）则不算网格线。
- MIN_CONTRAST            参考线强度的绝对下限（灰度级），低于此认为没有线。
- ABSENT_PENALTY          线数选择里每条落空（不可见）的梳子线的扣分；QUALITY_RANK 一维质量统一按第几高的峰归一化。
- DISK_RADIUS             分类圆盘半径（格）；ARM_NEAR/ARM_FAR 臂的取样范围（格，避开中心的星位点/标记）。
- ARM_ON                  一条臂的平均线强度达到参考线强度的这个比例才算「有线」。
- CELL_PATCH              格心取样小块的半径（格）。
- BLACK_RATIO/BLACK_LOW/BLACK_ABS/BLACK_FRACTION  黑子：暗阈值 = clip(局部木色 × BLACK_RATIO, BLACK_LOW,
  BLACK_ABS)，圆盘内至少 BLACK_FRACTION 的像素低于它。
- MIN_VALID               圆盘里去掉红色标记后至少剩下的像素比例（且不少于 4 个），不足则无法判定。
- MARKER_STONE            红色标记像素占圆盘的比例达到此值 → 一定有棋子，黑白由剩余像素中位数定。
- WHITE_DELTA/WHITE_STRONG  白子：无线且圆盘亮度中位数比木色高 WHITE_DELTA；高 WHITE_STRONG 则不看线。
- BARE_ARMS               四条臂最多只有这么多条有线时（多线数模式）认为圆盘被棋子盖住，白子不再要求比底色亮。
- RED_CHROMA/RED_MARGIN   红色标记：R - max(G, B) 大于 max(RED_CHROMA, 木色色度 + RED_MARGIN)。
- MAX_STONE_FRACTION/MAX_UNSURE  结果合理性：棋子数上限（占交叉点比例，15 线 → 180）；
  「既无线又不像棋子」的交叉点比例上限（仅线条路径检查）。
- FALLBACK_*              备选路径：斑块最少个数、相位聚合度、吸附容差（格）、工作尺寸、棋盘占短边比例、
  暗斑差分阈值、木色容差。
"""

from __future__ import annotations

import warnings
from dataclasses import dataclass
from typing import Any

import cv2
import numpy as np

from .chessvision import BoardNotFoundError

MAX_PIXELS = 16_000_000
WORK_PIXELS = 3_000_000

CLOSE_SIZE = 7
NOISE_FLOOR = 6
RUN_LENGTH = 11
MIN_SPACING = 12.0
MIN_BOARD_FRACTION = 0.2
MAX_SKEW = 0.15
PROFILE_SIGMA = 1.2
MIN_PEAK_GAP = 6.0
REF_RANK_FRACTION = 7 / 15
PEAK_CAP = 1.5
PEAK_FLOOR = 0.12
PEAK_LIMIT = 70
MID_PENALTY = 0.5
CANDIDATES = 3
MIN_LINE_FRACTION = 0.6
MIN_LINES_FLOOR = 5
LINE_PRESENT = 0.25
MIN_CONTRAST = 6.0
LINE_OVERRUN = 0.4
ABSENT_PENALTY = 1.0
QUALITY_RANK = 4

DISK_RADIUS = 0.35
ARM_NEAR = 0.18
ARM_FAR = 0.36
ARM_ON = 0.4
BLACK_RATIO = 0.62
BLACK_LOW = 45
BLACK_ABS = 120
BLACK_FRACTION = 0.7
MIN_VALID = 0.1
MARKER_STONE = 0.1
WHITE_DELTA = 8
RED_CHROMA = 45
RED_MARGIN = 30
WHITE_STRONG = 25
BARE_ARMS = 0
# 单一线数（五子棋）时，四条臂都没有线的点，圆盘里 75 分位亮度要比周围木色至少亮这么多才算白子：
# 真机截图里白子（含带数字的）的 75 分位比木色亮 20 级以上，空点（臂上有线）最多亮 6 级；
# 用 75 分位而不是中位数，是为了不被棋子上的数字、阴影压低。
BARE_DELTA = 8
CELL_PATCH = 0.18
MAX_STONE_FRACTION = 0.8
MAX_UNSURE = 0.1

#: 不依赖线条的备选：斑块半径相对格距的合理范围、至少需要的棋子数、相位聚合度。
FALLBACK_MIN_STONES = 8
FALLBACK_COHERENCE = 0.6
FALLBACK_SNAP = 0.2
FALLBACK_TINT = 24
FALLBACK_SIZE = 480
FALLBACK_BOARD_FRACTION = 0.36
FALLBACK_DARK = 50

CANCELLED = "棋盘识别已取消"
NOT_FOUND = "画面里没有找到棋盘：请确认棋盘完整可见"


@dataclass(frozen=True)
class Lattice:
    """交叉点网格：左上交叉点中心与格距，像素索引坐标（像素中心为整数）；size 是线数 N。"""

    x0: float
    y0: float
    dx: float
    dy: float
    size: int = 15


def min_lines(size: int) -> int:
    """一个方向上至少要清晰可见的网格线数（15 线 → 9）。"""
    return max(MIN_LINES_FLOOR, round(MIN_LINE_FRACTION * size))


def check_cancel(cancel) -> None:
    if cancel is not None and cancel.is_set():
        raise RuntimeError(CANCELLED)


# --------------------------------------------------------------------------- 细线图与投影


def line_maps(gray: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """灰度图 → (细暗结构, 水平长线, 垂直长线)，均为 uint8。"""
    kernel = np.ones((CLOSE_SIZE, CLOSE_SIZE), np.uint8)
    closed = cv2.morphologyEx(gray, cv2.MORPH_CLOSE, kernel)
    dark = cv2.subtract(cv2.subtract(closed, gray), NOISE_FLOOR)
    horizontal = cv2.morphologyEx(dark, cv2.MORPH_OPEN, np.ones((1, RUN_LENGTH), np.uint8))
    vertical = cv2.morphologyEx(dark, cv2.MORPH_OPEN, np.ones((RUN_LENGTH, 1), np.uint8))
    return dark, horizontal, vertical


def gaussian_kernel(sigma: float) -> np.ndarray:
    radius = max(1, int(3 * sigma + 0.5))
    axis = np.arange(-radius, radius + 1, dtype=np.float64)
    kernel = np.exp(-0.5 * (axis / sigma) ** 2)
    return kernel / kernel.sum()


def smooth(profile: np.ndarray, sigma: float = PROFILE_SIGMA) -> np.ndarray:
    return np.convolve(profile, gaussian_kernel(sigma), mode="same")


def parabola_offset(values: np.ndarray, index: int) -> float:
    """三点抛物线插值的亚像素偏移（-0.5~0.5）。"""
    if 0 < index < len(values) - 1:
        left, centre, right = values[index - 1], values[index], values[index + 1]
        denominator = left - 2 * centre + right
        if denominator < 0:
            return float(np.clip(0.5 * (left - right) / denominator, -0.5, 0.5))
    return 0.0


def find_peaks(values: np.ndarray, min_gap: float, limit: int) -> np.ndarray:
    """局部极大值（按高度从大到小做间隔抑制），返回亚像素位置，按位置排序。"""
    if len(values) < 3:
        return np.zeros(0)
    inner = (values[1:-1] > values[:-2]) & (values[1:-1] >= values[2:])
    index = np.nonzero(inner)[0] + 1
    index = index[values[index] > 0]
    order = index[np.argsort(-values[index], kind="stable")]
    kept: list[int] = []
    taken = np.zeros(len(values), bool)  # 已保留峰周围 min_gap 内的位置
    reach = int(np.ceil(min_gap)) - 1
    for item in order:
        if not taken[item]:
            kept.append(int(item))
            taken[max(0, item - reach) : item + reach + 1] = True
            if len(kept) >= limit:
                break
    return np.array(sorted(kept)) + np.array([parabola_offset(values, i) for i in sorted(kept)])


@dataclass
class Combs:
    """一条投影上的候选梳子：(分数, 第 0 条线位置, 间距)。"""

    items: list[tuple[float, float, float]]


def normalise(raw: np.ndarray, size: int, rank: int | None = None) -> np.ndarray | None:
    """投影 → 平滑并按「第 rank 高的峰」（默认 round(N × REF_RANK_FRACTION)）归一化、截顶。峰太少/太平时返回 None。"""
    values = smooth(raw)
    peaks = find_peaks(values, MIN_PEAK_GAP, PEAK_LIMIT)
    if len(peaks) < min_lines(size):
        return None
    heights = np.sort(np.interp(peaks, np.arange(len(values)), values))[::-1]
    rank = max(3, round(size * REF_RANK_FRACTION)) if rank is None else rank
    reference = float(heights[min(rank, len(heights) - 1)])
    if reference <= 1e-6:
        return None
    return np.minimum(values / reference, PEAK_CAP)


def interp_zero(values: np.ndarray, x: np.ndarray) -> np.ndarray:
    """等间隔采样值的线性插值（比 np.interp 快）：x 在 [0, len-1] 之外取 0。"""
    last = len(values) - 1
    base = np.minimum(np.floor(x).astype(np.intp), last - 1).clip(0)
    frac = x - base
    result = values[base] * (1.0 - frac) + values[base + 1] * frac
    return np.where((x >= 0) & (x <= last), result, 0.0)


def comb_scores(values: np.ndarray, start: np.ndarray, step: np.ndarray, size: int) -> np.ndarray:
    """批量给梳子假设打分：N 条线上的响应和 - 惩罚 × 线间中点的响应和。"""
    span = size - 1
    lines = start[:, None] + step[:, None] * np.arange(size)
    mids = start[:, None] + step[:, None] * (np.arange(span) + 0.5)
    on_line = interp_zero(values, lines).sum(axis=1)
    between = interp_zero(values, mids).sum(axis=1)
    return on_line - MID_PENALTY * between * (size / span)


def comb_quality(raw: np.ndarray, comb: tuple[float, float, float], size: int) -> float:
    """梳子在一维投影上的质量：每条线的响应（封顶 1）之和 - ABSENT_PENALTY × 响应低于 LINE_PRESENT 的线数。

    各线数用同一个参考（第 QUALITY_RANK 高的峰）归一化，才能互相比较（大线数的参考峰会落在噪声上）。
    """
    values = normalise(raw, size, QUALITY_RANK)
    if values is None:
        return -1.0
    _, start, step = comb
    response = np.interp(start + step * np.arange(size), np.arange(len(values)), values, left=0.0, right=0.0)
    return float(np.minimum(response, 1.0).sum() - ABSENT_PENALTY * (response < LINE_PRESENT).sum())


def refine_comb(values: np.ndarray, start: float, step: float, size: int) -> tuple[float, float, float]:
    """在假设附近两轮网格搜索，把位置/间距拉到分数峰值。"""
    best = (float(comb_scores(values, np.array([start]), np.array([step]), size)[0]), start, step)
    for span_a, span_d, count in ((2.0, 0.4, 17), (0.25, 0.04, 11)):
        offsets_a = np.linspace(-span_a, span_a, count)
        offsets_d = np.linspace(-span_d, span_d, count)
        starts = (best[1] + offsets_a)[:, None] + np.zeros((1, count))
        steps = (best[2] + offsets_d)[None, :] + np.zeros((count, 1))
        scores = comb_scores(values, starts.ravel(), steps.ravel(), size)
        top = int(np.argmax(scores))
        if scores[top] > best[0]:
            best = (float(scores[top]), float(starts.ravel()[top]), float(steps.ravel()[top]))
    return best


def comb_search(raw: np.ndarray, low: float, high: float, size: int, limit: int = CANDIDATES) -> Combs:
    """一条 1-D 投影上的周期梳子候选（格距在 [low, high] 内，N 条线都在投影范围内）。"""
    span = size - 1
    values = normalise(raw, size)
    if values is None or high <= low:
        return Combs([])
    peaks = find_peaks(values, MIN_PEAK_GAP, PEAK_LIMIT)
    peaks = peaks[np.interp(peaks, np.arange(len(values)), values) >= PEAK_FLOOR]
    if len(peaks) < min_lines(size):
        return Combs([])
    first, second = np.triu_indices(len(peaks), 1)
    gap = peaks[second] - peaks[first]
    counts = np.arange(1, span + 1)
    step = gap[:, None] / counts[None, :]
    start = np.broadcast_to(peaks[first][:, None], step.shape)
    inside = (step >= low) & (step <= high) & (start + span * step <= len(values) - 1 + 0.3 * step)
    start, step = start[inside], step[inside]
    if not len(start):
        return Combs([])
    scores = comb_scores(values, start, step, size)
    chosen: list[tuple[float, float, float]] = []
    for index in np.argsort(-scores)[:60]:
        a, d = float(start[index]), float(step[index])
        if any(abs(a - other_a) < 2.0 and abs(d - other_d) < 0.3 for _, other_a, other_d in chosen):
            continue
        refined = refine_comb(values, a, d, size)
        if any(abs(refined[1] - oa) < 2.0 and abs(refined[2] - od) < 0.3 for _, oa, od in chosen):
            continue
        chosen.append(refined)
        if len(chosen) >= limit:
            break
    chosen.sort(key=lambda item: -item[0])
    return Combs(chosen)


def weighted_line(x: np.ndarray, y: np.ndarray, weight: np.ndarray) -> tuple[float, float]:
    """加权最小二乘直线 → (斜率, 截距)；权重与 np.polyfit(w=…) 一致（残差乘 w，即按 w² 加权）。"""
    w2 = weight.astype(np.float64) ** 2
    total = w2.sum()
    mean_x, mean_y = (w2 * x).sum() / total, (w2 * y).sum() / total
    spread = (w2 * (x - mean_x) ** 2).sum()
    slope = (w2 * (x - mean_x) * (y - mean_y)).sum() / spread if spread > 0 else 0.0
    return float(slope), float(mean_y - slope * mean_x)


def fit_lines(raw: np.ndarray, start: float, step: float, size: int) -> tuple[float, float, int] | None:
    """逐线亚像素峰值 + 稳健线性回归 → (第 0 条线位置, 间距, 参与回归的线数)。"""
    values = smooth(raw, 1.0)
    window = max(2, round(0.12 * step))
    need = min_lines(size) - 2
    offsets = np.arange(-window, window + 1)
    for _ in range(3):
        ks = np.arange(size)
        centre = np.rint(start + step * ks).astype(np.intp)
        usable = (centre - window >= 1) & (centre + window + 1 <= len(values) - 1)
        ids_a, centre = ks[usable], centre[usable]
        around = values[centre[:, None] + offsets[None, :]]
        local = centre + offsets[np.argmax(around, axis=1)]
        w_a = values[local]
        positive = w_a > 0
        ids_a, local, w_a = ids_a[positive], local[positive], w_a[positive]
        if len(ids_a) < need:
            return None
        left, right = values[local - 1], values[local + 1]
        denominator = left - 2 * w_a + right
        shift = np.where(
            denominator < 0,
            np.clip(0.5 * (left - right) / np.where(denominator < 0, denominator, -1.0), -0.5, 0.5),
            0.0,
        )
        pos_a = local + shift
        keep = np.ones(len(ids_a), bool)
        for _ in range(4):
            if keep.sum() < need:
                return None
            slope, intercept = weighted_line(ids_a[keep], pos_a[keep], w_a[keep])
            residual = np.abs(pos_a - (intercept + slope * ids_a))
            updated = residual <= 1.2
            if (updated == keep).all():
                break
            keep = updated
        if slope <= 0:
            return None
        start, step = float(intercept), float(slope)
    return start, step, int(keep.sum())


# --------------------------------------------------------------------------- 二维验证


class Detector:
    """一帧的细线图、积分图与候选格网搜索；sizes 是允许的线数（只有一个时等价于固定线数）。"""

    def __init__(self, gray: np.ndarray, sizes: tuple[int, ...] = (15,), cancel=None):
        self.cancel = cancel
        self.sizes = tuple(sizes)
        self.height, self.width = gray.shape
        self.dark, self.horizontal, self.vertical = line_maps(gray)
        check_cancel(cancel)
        self.rows_sum = cv2.integral(self.horizontal, sdepth=cv2.CV_32S)
        self.cols_sum = cv2.integral(self.vertical, sdepth=cv2.CV_32S)
        self._global: dict[int, tuple[Combs, Combs]] = {}

    def row_profile(self, left: int = 0, right: int | None = None) -> np.ndarray:
        right = self.width if right is None else right
        column = (self.rows_sum[:, right] - self.rows_sum[:, left]).astype(np.float64)
        return np.diff(column)

    def col_profile(self, top: int = 0, bottom: int | None = None) -> np.ndarray:
        bottom = self.height if bottom is None else bottom
        row = (self.cols_sum[bottom, :] - self.cols_sum[top, :]).astype(np.float64)
        return np.diff(row)

    def x_range(self, a: float, d: float, size: int) -> tuple[int, int]:
        return (
            max(0, round(a - 0.3 * d)),
            min(self.width, round(a + (size - 1) * d + 0.3 * d) + 1),
        )

    def y_range(self, a: float, d: float, size: int) -> tuple[int, int]:
        return (
            max(0, round(a - 0.3 * d)),
            min(self.height, round(a + (size - 1) * d + 0.3 * d) + 1),
        )

    def spacing_limits(self, size: int) -> tuple[float, float, float, float]:
        short = min(self.width, self.height)
        low = max(MIN_SPACING, MIN_BOARD_FRACTION * short / (size - 1))
        return low, self.width / (size - 1), low, self.height / (size - 1)

    @staticmethod
    def band_mean(image: np.ndarray, horizontal: bool, centre: int, low: int, high: int) -> float:
        """沿一条线（±1 像素容差）在 [low, high) 内的平均线强度；区间为空时为 0。"""
        low, high = max(0, low), min(image.shape[1 if horizontal else 0], high)
        if high <= low or centre < 1 or centre >= image.shape[0 if horizontal else 1] - 1:
            return 0.0
        if horizontal:
            return float(image[centre - 1 : centre + 2, low:high].max(axis=0).mean())
        return float(image[low:high, centre - 1 : centre + 2].max(axis=1).mean())

    def support(self, lattice: Lattice) -> tuple[np.ndarray, np.ndarray, float, float, int, int] | None:
        """沿每条候选网格线统计可见线段 → (水平线强度×N, 垂直线强度×N, 水平参考强度, 垂直参考强度, 水平可见线数, 垂直可见线数)。

        一条线必须在格网两端「停住」：延伸出格网的长线（UI 分割线、棋盘外框）强度记 0，
        否则整张网格错位一格时分数会和正确位置打平。不合格（线太少、太弱、出画面）返回 None。
        """
        size = lattice.size
        span = size - 1
        result: list[np.ndarray] = []
        references: list[float] = []
        visible: list[int] = []
        for horizontal in (True, False):
            if horizontal:
                image, lines, other, spacing = self.horizontal, lattice.y0, lattice.x0, lattice.dy
                cross, extent = lattice.dx, self.width
            else:
                image, lines, other, spacing = self.vertical, lattice.x0, lattice.y0, lattice.dx
                cross, extent = lattice.dy, self.height
            low, high = round(other), round(other + span * cross) + 1
            if low < 0 or high > extent:
                return None
            strength = np.zeros(size)
            between = np.zeros(span)
            for k in range(size):
                centre = round(lines + spacing * k)
                if not 1 <= centre < image.shape[0 if horizontal else 1] - 1:
                    return None
                strength[k] = self.band_mean(image, horizontal, centre, low, high)
                if k not in (0, span):
                    continue  # 错位一格只会发生在首尾两条线上，中间的线不需要查（木纹残影会误伤）。
                out_low = self.band_mean(image, horizontal, centre, low - int(0.8 * cross), low - int(0.25 * cross))
                out_high = self.band_mean(image, horizontal, centre, high + int(0.25 * cross), high + int(0.8 * cross))
                if max(out_low, out_high) > LINE_OVERRUN * strength[k]:
                    strength[k] = 0.0
            for k in range(span):
                centre = round(lines + spacing * (k + 0.5))
                between[k] = self.band_mean(image, horizontal, centre, low, high)
            reference = float(np.percentile(strength, 70))
            if reference < MIN_CONTRAST:
                return None
            floor = max(LINE_PRESENT * reference, 2.5 * float(np.percentile(between, 25)) + 1.0)
            count = int((strength >= floor).sum())
            if count < min_lines(size):
                return None
            result.append(strength)
            references.append(reference)
            visible.append(count)
        return result[0], result[1], references[0], references[1], visible[0], visible[1]

    def evaluate(self, x_cand: tuple[float, float], y_cand: tuple[float, float], size: int):
        """候选 (x0, dx)、(y0, dy) → 逐线回归精修后的 (格网, 支持度)；不合格返回 None。"""
        x0, dx = x_cand
        y0, dy = y_cand
        for _ in range(2):
            left, right = self.x_range(x0, dx, size)
            fitted = fit_lines(self.row_profile(left, right), y0, dy, size)
            if fitted is None:
                return None
            y0, dy, _ = fitted
            top, bottom = self.y_range(y0, dy, size)
            fitted = fit_lines(self.col_profile(top, bottom), x0, dx, size)
            if fitted is None:
                return None
            x0, dx, _ = fitted
        if dx < MIN_SPACING or dy < MIN_SPACING or abs(dx - dy) > MAX_SKEW * (dx + dy) / 2:
            return None
        lattice = Lattice(x0, y0, dx, dy, size)
        support = self.support(lattice)
        return None if support is None else (lattice, support)

    def candidates(self, size: int) -> list:
        """线数固定为 size 时的候选格网（逐个二维验证后留下的）。"""
        pairs, _ = self.pairs(size)
        found = []
        seen: set[tuple[int, int, int, int]] = set()
        for x_cand, y_cand in pairs:
            key = (round(x_cand[0]), round(x_cand[1] * 4), round(y_cand[0]), round(y_cand[1] * 4))
            if key in seen:
                continue
            seen.add(key)
            result = self.evaluate(x_cand, y_cand, size)
            if result is not None:
                found.append(result)
        return found

    def pairs(self, size: int, global_only: bool = False):
        """一维投影上的 (x 梳子, y 梳子) 候选对与一维质量（x、y 最佳梳子质量之和）。"""
        low_x, high_x, low_y, high_y = self.spacing_limits(size)
        if size not in self._global:
            self._global[size] = (
                comb_search(self.col_profile(), low_x, high_x, size),
                comb_search(self.row_profile(), low_y, high_y, size),
            )
        x_search, y_search = self._global[size]
        quality = -1.0
        if x_search.items and y_search.items:
            quality = comb_quality(self.col_profile(), x_search.items[0], size) + comb_quality(
                self.row_profile(), y_search.items[0], size
            )
        if global_only:
            return [], quality
        x_global, y_global = x_search.items, y_search.items
        check_cancel(self.cancel)
        pairs: list[tuple[tuple[float, float], tuple[float, float]]] = []
        for _, xa, xd in x_global[:2]:
            left, right = self.x_range(xa, xd, size)
            near = comb_search(
                self.row_profile(left, right), max(low_y, xd * (1 - MAX_SKEW)), min(high_y, xd * 1.18), size
            )
            pairs += [((xa, xd), (ya, yd)) for _, ya, yd in near.items]
        for _, ya, yd in y_global[:2]:
            top, bottom = self.y_range(ya, yd, size)
            near = comb_search(
                self.col_profile(top, bottom), max(low_x, yd * (1 - MAX_SKEW)), min(high_x, yd * 1.18), size
            )
            pairs += [((xa, xd), (ya, yd)) for _, xa, xd in near.items]
        pairs += [((xa, xd), (ya, yd)) for _, xa, xd in x_global[:2] for _, ya, yd in y_global[:2]]
        if x_global and y_global:
            # 首行/首列整条被棋子盖住时，错位一格（把棋盘外框当成末行）的梳子分数会更高：补上最佳梳子的 ±1 格变体，
            # 让二维验证按整条线的可见度决定。
            _, xa, xd = x_global[0]
            _, ya, yd = y_global[0]
            pairs += [((xa + k * xd, xd), (ya, yd)) for k in (-1, 1)]
            pairs += [((xa, xd), (ya + k * yd, yd)) for k in (-1, 1)]
        check_cancel(self.cancel)
        return pairs, quality

    def locate(self) -> Lattice | None:
        """在允许的线数里找最合理的格网。多个线数时，一维质量 ≤ 0（梳子大半落空）的线数不做二维验证。"""
        sizes = self.sizes
        if len(sizes) > 1:
            sizes = tuple(n for n in sizes if self.pairs(n, global_only=True)[1] > 0)
            check_cancel(self.cancel)
        found = []
        for n in sizes:
            found += self.candidates(n)
        if not found:
            return None
        # 候选之间用同一个参考强度比较：一条线达到参考强度的一半就记满分，缺线（强度≈0）不得分。
        ref_h = max(item[1][2] for item in found)
        ref_v = max(item[1][3] for item in found)
        penalty = ABSENT_PENALTY if len(self.sizes) > 1 else 0.0

        def score(item) -> float:
            lattice, (horizontal, vertical, _, _, seen_h, seen_v) = item
            total = float(
                np.clip(horizontal / (0.5 * ref_h), 0, 1).sum() + np.clip(vertical / (0.5 * ref_v), 0, 1).sum()
            )
            return total - penalty * (2 * lattice.size - seen_h - seen_v)

        return max(found, key=score)[0]


# --------------------------------------------------------------------------- 分类


def disk_offsets(radius: float) -> tuple[np.ndarray, np.ndarray]:
    span = int(np.ceil(radius))
    yy, xx = np.mgrid[-span : span + 1, -span : span + 1]
    inside = xx**2 + yy**2 <= radius**2
    return xx[inside], yy[inside]


def sample(image: np.ndarray, x: np.ndarray, y: np.ndarray) -> np.ndarray:
    """最近邻取样，坐标越界时夹到边缘。"""
    height, width = image.shape[:2]
    xi = np.clip(np.rint(x).astype(np.intp), 0, width - 1)
    yi = np.clip(np.rint(y).astype(np.intp), 0, height - 1)
    return image[yi, xi]


def cell_brightness(gray: np.ndarray, lattice: Lattice, valid: np.ndarray) -> np.ndarray:
    """每个交叉点附近格心（棋子盖不到）的亮度中位数 → (N, N) 局部木色亮度。

    格心取 (2r+1)² 小块的中位数压住木纹；每个交叉点用周围 4×4 个格子（边角处更少）的中位数。
    """
    size = lattice.size
    span = size - 1
    centres_x = lattice.x0 + lattice.dx * (np.arange(span) + 0.5)
    centres_y = lattice.y0 + lattice.dy * (np.arange(span) + 0.5)
    gx, gy = np.meshgrid(centres_x, centres_y)
    reach = max(1, int(CELL_PATCH * min(lattice.dx, lattice.dy)))
    offsets = np.arange(-reach, reach + 1)
    px = (gx[..., None, None] + offsets[None, None, None, :] + np.zeros((1, 1, len(offsets), 1))).reshape(
        span, span, -1
    )
    py = (gy[..., None, None] + offsets[None, None, :, None] + np.zeros((1, 1, 1, len(offsets)))).reshape(
        span, span, -1
    )
    patch = np.where(sample(valid, px, py), sample(gray, px, py).astype(np.float64), np.nan)
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", RuntimeWarning)  # 整块格心都被红色标记盖住时是全 NaN，后面会回退到全局中位数。
        values = np.nanmedian(patch, axis=2)
    values = np.where(np.isnan(values), np.nanmedian(values), values)
    padded = np.full((span + 4, span + 4), np.nan)
    padded[2:-2, 2:-2] = values
    # 交叉点 (i, j) 周围的格子是 i-2..i+1 × j-2..j+1：四次平移叠起来取中位数。
    stack = [padded[dj : dj + size, di : di + size] for dj in range(4) for di in range(4)]
    return np.nanmedian(np.stack(stack), axis=0)


def edge_reference(dark_h: np.ndarray, dark_v: np.ndarray, lattice: Lattice) -> tuple[float, float]:
    """水平/垂直网格线在两个交叉点正中的平均强度：取 75 分位当作「一条清晰线」的参考强度。"""
    size = lattice.size
    span = size - 1
    count = max(3, int(0.4 * lattice.dx))
    t = np.linspace(0.3, 0.7, count)
    xs = lattice.x0 + lattice.dx * np.arange(size)
    ys = lattice.y0 + lattice.dy * np.arange(size)
    hx = xs[None, :span, None] + t[None, None, :] * lattice.dx + np.zeros((size, 1, 1))
    hy = ys[:, None, None] + np.zeros((1, span, count))
    horizontal = sample(dark_h, hx, hy).astype(np.float64).mean(axis=2)
    vx = xs[None, :, None] + np.zeros((span, 1, count))
    vy = ys[:span, None, None] + t[None, None, :] * lattice.dy + np.zeros((1, size, 1))
    vertical = sample(dark_v, vx, vy).astype(np.float64).mean(axis=2)
    return float(np.percentile(horizontal, 75)), float(np.percentile(vertical, 75))


def classify(
    work: np.ndarray,
    gray: np.ndarray,
    dark: np.ndarray,
    lattice: Lattice,
    bare_white: bool = False,
    bare_delta: float | None = None,
) -> tuple[list[str], int, int]:
    """格网 → (N 行棋盘, 棋子数, 无法判定的交叉点数)。

    bare_white：四条臂上全无线的点就是白子（空点的臂上一定看得到线），不要求明显比底色亮；
    bare_delta：给定时，这类点至少要比底色亮这么多（防止线条整体很淡时把空点当成白子）。
    """
    size = lattice.size
    span = size - 1
    xs = lattice.x0 + lattice.dx * np.arange(size)
    ys = lattice.y0 + lattice.dy * np.arange(size)
    blue, green, red = (channel.astype(np.int16) for channel in cv2.split(work))
    chroma = red - np.maximum(green, blue)
    centres_x = lattice.x0 + lattice.dx * (np.arange(span) + 0.5)
    centres_y = lattice.y0 + lattice.dy * (np.arange(span) + 0.5)
    gx, gy = np.meshgrid(centres_x, centres_y)
    base_chroma = float(np.median(sample(chroma, gx, gy)))
    marker = (chroma > max(RED_CHROMA, base_chroma + RED_MARGIN)).astype(np.uint8)
    marker = cv2.dilate(marker, np.ones((3, 3), np.uint8)).astype(bool)
    valid = ~marker
    background = cell_brightness(gray, lattice, valid)

    masked = dark.copy()
    masked[marker] = 0
    dark_h = cv2.dilate(masked, np.ones((3, 1), np.uint8))
    dark_v = cv2.dilate(masked, np.ones((1, 3), np.uint8))
    ref_h, ref_v = edge_reference(dark_h, dark_v, lattice)

    radius = DISK_RADIUS * min(lattice.dx, lattice.dy)
    ox, oy = disk_offsets(max(2.0, radius))
    px = xs[None, :, None] + ox[None, None, :] + np.zeros((size, 1, 1))
    py = ys[:, None, None] + oy[None, None, :] + np.zeros((1, size, 1))
    patch = sample(gray, px, py).astype(np.float64)
    good = sample(valid, px, py)
    good_count = good.sum(axis=2)
    enough = good_count >= max(4, MIN_VALID * good.shape[2])
    patch_nan = np.where(good & enough[..., None], patch, np.nan)
    median = np.where(enough, np.nanmedian(np.where(enough[..., None], patch_nan, 0.0), axis=2), np.nan)
    threshold = np.clip(background * BLACK_RATIO, BLACK_LOW, BLACK_ABS)
    dark_fraction = np.where(good, patch < threshold[..., None], False).sum(axis=2) / np.maximum(good_count, 1)
    # 圆盘里有足够多的红色标记像素：标记只会画在棋子上，剩下的像素中位数决定黑白（大标记会把圆盘吃掉大半）。
    marked = enough & (1 - good_count / good.shape[2] >= MARKER_STONE)
    dark_median = median < threshold
    black = enough & ((~marked & (dark_fraction >= BLACK_FRACTION)) | (marked & dark_median))
    count = max(3, round((ARM_FAR - ARM_NEAR) * lattice.dx))
    t = np.linspace(ARM_NEAR, ARM_FAR, count)
    on = np.zeros((size, size), int)
    present = np.zeros((size, size), int)
    grid_x = xs[None, :] + np.zeros((size, 1))
    grid_y = ys[:, None] + np.zeros((1, size))
    for sign in (-1, 1):
        sx = grid_x[..., None] + sign * t * lattice.dx
        sy = grid_y[..., None] + np.zeros(count)
        evidence = sample(dark_h, sx, sy).astype(np.float64).mean(axis=2)
        exists = np.ones((size, size), bool)
        exists[:, 0 if sign < 0 else size - 1] = False
        present += exists
        on += exists & (evidence >= ARM_ON * ref_h)
        sx = grid_x[..., None] + np.zeros(count)
        sy = grid_y[..., None] + sign * t * lattice.dy
        evidence = sample(dark_v, sx, sy).astype(np.float64).mean(axis=2)
        exists = np.ones((size, size), bool)
        exists[0 if sign < 0 else size - 1, :] = False
        present += exists
        on += exists & (evidence >= ARM_ON * ref_v)
    has_lines = on >= np.minimum(present, 3)

    bright = median - background >= WHITE_DELTA
    # 线条只会让圆盘变暗，不会让中位数比木色亮：明显更亮就是白子，即使标记的残影被当成了「线」。
    strong = enough & (median - background >= WHITE_STRONG)
    # 浅色底上的白子不比底色亮：四条臂全被盖住（线被棋子遮住）也是白子；只在确认有线条证据的多线数模式用。
    covered = bare_white & (on <= BARE_ARMS) & (present >= 2)
    if bare_delta is not None:
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", RuntimeWarning)  # 没有有效像素的点是整块 NaN，比较结果为 False。
            upper = np.nanpercentile(patch_nan, 75, axis=2)
        covered &= upper - background >= bare_delta
    white = ~black & enough & (strong | marked | (~has_lines & (bright | covered)))
    unsure = ~black & ~has_lines & ~white
    board = ["".join("x" if black[j, i] else "o" if white[j, i] else "." for i in range(size)) for j in range(size)]
    return board, int(black.sum() + white.sum()), int(unsure.sum())


# --------------------------------------------------------------------------- 备选：棋子中心


def is_round(mask: np.ndarray, x: int, y: int, radius: float) -> bool:
    """八个方向从中心走到斑块边缘：圆盘每个方向都约等于半径（相邻棋子会让至多两个方向变长），长条/大块不行。"""
    steps = np.arange(0, int(2.2 * radius) + 1)
    long_arms = 0
    for angle in np.linspace(0, 2 * np.pi, 8, endpoint=False):
        px = np.clip(np.rint(x + steps * np.cos(angle)).astype(int), 0, mask.shape[1] - 1)
        py = np.clip(np.rint(y + steps * np.sin(angle)).astype(int), 0, mask.shape[0] - 1)
        outside = np.nonzero(mask[py, px] == 0)[0]
        reach = steps[outside[0]] if len(outside) else steps[-1] + 1
        if reach < 0.6 * radius:
            return False
        long_arms += reach > 1.45 * radius
    return long_arms <= 2


def stone_centres(gray: np.ndarray, size: int = 15) -> tuple[np.ndarray, float] | None:
    """没有线条证据时，用黑子斑块的中心做备选。返回 (N×2 中心, 半径) 或 None。

    只用黑子：它们又黑又匀，用大核闭运算差分一抓一个准；白子和木色差太小，抓不稳，留给分类阶段按亮度判。
    斑块半径按画面尺寸限定在棋子的合理范围内（格距 ≥ MIN_SPACING、棋盘至少占短边的 FALLBACK_BOARD_FRACTION），
    文字、木纹这类细结构的距离变换峰值太小，被半径下限挡掉；紧挨画面边缘的斑块一律不要（形态学边缘伪影）。
    """
    span = size - 1
    height, width = gray.shape
    scale = min(1.0, FALLBACK_SIZE / max(height, width))
    small = cv2.resize(gray, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA) if scale < 1 else gray
    spacing_low = max(MIN_SPACING, FALLBACK_BOARD_FRACTION * min(height, width) / span)
    spacing_high = min(height, width) / span
    low, high = 0.36 * spacing_low * scale, 0.55 * spacing_high * scale
    kernel_size = int(2 * high + 3) | 1
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (kernel_size, kernel_size))
    dark = cv2.subtract(cv2.morphologyEx(small, cv2.MORPH_CLOSE, kernel), small)
    mask = (dark >= FALLBACK_DARK).astype(np.uint8)
    mask = cv2.morphologyEx(mask, cv2.MORPH_OPEN, np.ones((3, 3), np.uint8))
    distance = cv2.distanceTransform(mask, cv2.DIST_L2, 5)
    window = max(3, int(low)) | 1
    local_max = distance == cv2.dilate(distance, np.ones((window, window), np.uint8))
    ys, xs = np.nonzero((distance >= low) & (distance <= high) & local_max)
    points = [
        (float(x), float(y), float(distance[y, x]))
        for x, y in zip(xs, ys, strict=True)
        if min(x, y, small.shape[1] - 1 - x, small.shape[0] - 1 - y) > distance[y, x]
        and is_round(mask, int(x), int(y), float(distance[y, x]))
    ]
    if len(points) < FALLBACK_MIN_STONES:
        return None
    mid = float(np.median([p[2] for p in points]))
    unique: list[tuple[float, float, float]] = []
    for x, y, radius in points:
        if not 0.8 * mid <= radius <= 1.25 * mid:
            continue
        if all(np.hypot(x - ox, y - oy) > 1.2 * mid for ox, oy, _ in unique):
            unique.append((x, y, radius))
    if len(unique) < FALLBACK_MIN_STONES:
        return None
    return np.array([[p[0], p[1]] for p in unique]) / scale, float(np.mean([p[2] for p in unique])) / scale


def phase_fit(values: np.ndarray, low: float, high: float) -> tuple[float, float, float]:
    """一维相位聚合：找使 Σ exp(2πi x/d) 模最大的格距 d 与相位 → (d, 相位, 聚合度)。"""
    best = (0.0, 0.0, 0.0)
    for step in np.arange(low, high, 0.05):
        z = np.exp(2j * np.pi * values / step).mean()
        if abs(z) > best[2]:
            best = (float(step), float(np.angle(z) / (2 * np.pi) * step), float(abs(z)))
    return best


def snap_axis(values: np.ndarray, step: float, phase: float) -> tuple[float, float, np.ndarray] | None:
    """按相位把坐标吸附到最近的格线序号：剔除偏离超过 FALLBACK_SNAP 格的点，用序号做线性回归精修。"""
    for _ in range(3):
        index = np.rint((values - phase) / step)
        inlier = np.abs(values - (phase + index * step)) <= FALLBACK_SNAP * step
        if inlier.sum() < FALLBACK_MIN_STONES or len(np.unique(index[inlier])) < 3:
            return None
        slope, intercept = np.polyfit(index[inlier], values[inlier], 1)
        step, phase = float(slope), float(intercept)
    return step, phase, inlier


def board_extent(frame: np.ndarray, centres: np.ndarray, radius: float) -> tuple[float, float, float, float] | None:
    """木色区域外框 (左, 上, 右, 下)：棋子外圈最常见的颜色就是木色，取包含最多棋子的同色连通区域。"""
    height, width = frame.shape[:2]
    angles = np.linspace(0, 2 * np.pi, 8, endpoint=False)
    ring_x = np.clip(np.rint(centres[:, :1] + 1.45 * radius * np.cos(angles)), 0, width - 1).astype(np.intp)
    ring_y = np.clip(np.rint(centres[:, 1:] + 1.45 * radius * np.sin(angles)), 0, height - 1).astype(np.intp)
    colours = np.median(frame[ring_y, ring_x].astype(np.float64), axis=1)
    keys = [tuple(k) for k in (colours // 24).astype(int)]
    best_key = max(set(keys), key=keys.count)
    colour = colours[[k == best_key for k in keys]].mean(axis=0)
    scale = min(1.0, 480.0 / max(height, width))
    small = cv2.resize(frame, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA) if scale < 1 else frame
    small = cv2.GaussianBlur(small, (0, 0), max(1.0, radius * scale * 0.4))
    mask = (np.abs(small.astype(np.float64) - colour).max(axis=2) <= FALLBACK_TINT).astype(np.uint8)
    mask = cv2.morphologyEx(mask, cv2.MORPH_CLOSE, np.ones((5, 5), np.uint8))
    _, labels, stats, _ = cv2.connectedComponentsWithStats(mask)
    column = np.clip((ring_x * scale).astype(int), 0, small.shape[1] - 1)
    row = np.clip((ring_y * scale).astype(int), 0, small.shape[0] - 1)
    votes = np.bincount(labels[row, column].ravel(), minlength=len(stats))
    votes[0] = 0
    seed = int(np.argmax(votes))
    if votes[seed] < FALLBACK_MIN_STONES * 4:
        return None
    x, y, w, h = stats[seed][:4]
    return x / scale, y / scale, (x + w) / scale, (y + h) / scale


def axis_fit(values: np.ndarray, low: float, high: float):
    """相位聚合 + 吸附回归 → (格距, 相位, 内点掩码)；聚合度不够或格线序号太少返回 None。"""
    step, phase, coherence = phase_fit(values, low, high)
    if coherence < FALLBACK_COHERENCE:
        return None
    return snap_axis(values, step, phase)


def fallback_lattice(frame: np.ndarray, gray: np.ndarray, size: int) -> Lattice | None:
    """棋子中心 → 木色外框内的棋子 → 格距/相位，再把 N 条线在外框里居中摆放（只在网格线检测失败时使用）。"""
    span = size - 1
    found = stone_centres(gray, size)
    if found is None:
        return None
    centres, radius = found
    extent = board_extent(frame, centres, radius)
    if extent is None:
        return None
    left, top, right, bottom = extent
    inside = (centres[:, 0] >= left) & (centres[:, 0] <= right) & (centres[:, 1] >= top) & (centres[:, 1] <= bottom)
    centres = centres[inside]
    if len(centres) < FALLBACK_MIN_STONES:
        return None
    fit_x = axis_fit(centres[:, 0], radius * 1.9, radius * 2.7)
    fit_y = axis_fit(centres[:, 1], radius * 1.9, radius * 2.7)
    if fit_x is None or fit_y is None:
        return None
    dx, px, _ = fit_x
    dy, py, _ = fit_y
    if abs(dx - dy) > MAX_SKEW * (dx + dy) / 2 or dx < MIN_SPACING or dy < MIN_SPACING:
        return None
    x0 = px + dx * round(((left + right) / 2 - span / 2 * dx - px) / dx)
    y0 = py + dy * round(((top + bottom) / 2 - span / 2 * dy - py) / dy)
    if x0 < 0 or y0 < 0 or x0 + span * dx > frame.shape[1] or y0 + span * dy > frame.shape[0]:
        return None
    return Lattice(x0, y0, dx, dy, size)


# --------------------------------------------------------------------------- 入口


def recognize_board(frame: np.ndarray, lines: tuple[int, ...] = (15,), cancel=None) -> dict[str, Any]:
    """设备帧（BGR）→ N×N 棋盘、归一化网格、线数 size 与棋子数；没有棋盘时抛 BoardNotFoundError。

    lines 是允许的线数：只有一个（五子棋 15）时可以用黑子斑块备选；多个（围棋 19/13/9）时自动选。
    """
    if not isinstance(frame, np.ndarray) or frame.dtype != np.uint8 or frame.ndim != 3 or frame.shape[2] != 3:
        raise ValueError("不支持的设备画面")
    height, width = frame.shape[:2]
    if height * width > MAX_PIXELS or not frame.size:
        raise ValueError("设备画面过大或为空")
    lines = tuple(lines)
    if not lines or any(n < 5 for n in lines):
        raise ValueError("线数不合法")
    check_cancel(cancel)

    work = frame
    if height * width > WORK_PIXELS:
        shrink = (WORK_PIXELS / (height * width)) ** 0.5
        work = cv2.resize(frame, None, fx=shrink, fy=shrink, interpolation=cv2.INTER_AREA)
    work_h, work_w = work.shape[:2]
    gray = cv2.cvtColor(work, cv2.COLOR_BGR2GRAY)
    detector = Detector(gray, lines, cancel)
    lattice = detector.locate()
    check_cancel(cancel)
    via_lines = lattice is not None
    if lattice is None:
        lattice = fallback_lattice(work, gray, lines[0]) if len(lines) == 1 else None
        if lattice is None:
            raise BoardNotFoundError(NOT_FOUND)
    size = lattice.size
    # 臂上无线 = 白子：只在确认有线条证据的格网上用；单一线数（五子棋）额外要求比底色亮一点。
    board, stones, unsure = classify(
        work,
        gray,
        detector.dark,
        lattice,
        bare_white=via_lines,
        bare_delta=BARE_DELTA if len(lines) == 1 else None,
    )
    check_cancel(cancel)
    # 备选格网没有线条证据，「无线且不像棋子」就是普通空点，不能拿来判断合理性。
    if stones > MAX_STONE_FRACTION * size * size or (via_lines and unsure > MAX_UNSURE * size * size):
        raise BoardNotFoundError(NOT_FOUND)
    return {
        "size": size,
        "board": board,
        # 交叉点中心的连续坐标（像素中心 +0.5），归一化到画面宽高：点击与画面标注都用它。
        "grid": {
            "x0": float((lattice.x0 + 0.5) / work_w),
            "y0": float((lattice.y0 + 0.5) / work_h),
            "dx": float(lattice.dx / work_w),
            "dy": float(lattice.dy / work_h),
        },
        "stones": stones,
    }
