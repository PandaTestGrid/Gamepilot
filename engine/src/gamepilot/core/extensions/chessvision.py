"""棋盘识别：用随扩展分发的 YOLOv8 ONNX 模型从设备画面里直接认出棋盘与棋子。

和模板比对的区别：模型自己找到棋盘框（不需要用户点两个角），也不依赖棋子皮肤。
模型输出是 YOLOv5 风格的 ``(25200, 20)``：4 个框 + 1 个目标分 + 15 个类别
（黑马/象/士/将/车/炮/卒、红车/马/仕/帅/相/炮/兵、棋盘）。

流程与参考实现一致，但格位由棋盘框几何精确换算（不是按整幅 640 均分）：

1. 整幅画面检测一次，取棋盘框；
2. 按棋盘框外扩半格裁剪，缩放到 640×640 再检测一次（棋子更大、更准）；
3. 每个棋子框中心 → 第几列/第几行 → 10×9 棋盘；
4. 底线三行里有谁的老将 → 判断哪一方在下方，再统一成「黑在上」的标准朝向。
"""

from __future__ import annotations

import threading
from typing import Any

import cv2
import numpy as np

IMAGE_SIZE = 640
CONFIDENCE = 0.7
IOU = 0.5
MAX_PIXELS = 16_000_000

#: 模型类别顺序（与 ONNX 里的 names 一致）；最后一个是棋盘框。
LABELS = ("n", "b", "a", "k", "r", "c", "p", "R", "N", "A", "K", "B", "C", "P", "board")
#: 每种棋子在真实对局里最多的数量：超出的检测框直接丢掉。
LIMITS = (2, 2, 2, 1, 2, 2, 5, 2, 2, 2, 1, 2, 2, 5, 1)
BOARD_INDEX = 14


class BoardNotFoundError(ValueError):
    """画面里没有棋盘（别的界面、空棋盘、被遮挡）：不是故障，调用方可以照常返回截图。"""


SESSION_LOCK = threading.Lock()
SESSION: tuple[str, Any] | None = None


def session_for(model_path: str):
    """按路径缓存 ONNX 会话（首次加载约 0.3 秒）。"""
    global SESSION
    with SESSION_LOCK:
        if SESSION is not None and SESSION[0] == model_path:
            return SESSION[1]
        try:
            import onnxruntime as ort
        except ImportError as exc:  # pragma: no cover - 依赖缺失时给出可执行提示
            raise RuntimeError("棋盘识别需要 onnxruntime，请安装后重启引擎") from exc
        session = ort.InferenceSession(model_path, providers=["CPUExecutionProvider"])
        SESSION = (model_path, session)
        return session


def iou(left, right) -> float:
    width = max(0.0, min(left[2], right[2]) - max(left[0], right[0]))
    height = max(0.0, min(left[3], right[3]) - max(left[1], right[1]))
    intersection = width * height
    union = (left[2] - left[0]) * (left[3] - left[1]) + (right[2] - right[0]) * (right[3] - right[1]) - intersection
    return intersection / union if union > 0 else 0.0


def filter_rows(rows, confidence: float = CONFIDENCE) -> list[list[float]]:
    """模型原始输出 → 置信度过滤 + NMS + 棋子数量上限。纯函数，好单测。"""
    detections: list[list[float]] = []
    for row in rows:
        classes = row[5:20]
        index = int(np.argmax(classes))
        score = float(row[4]) * float(classes[index])
        if score < confidence:
            continue
        x, y, w, h = (float(value) for value in row[:4])
        detections.append([x - w / 2, y - h / 2, x + w / 2, y + h / 2, score, index])
    detections.sort(key=lambda item: -item[4])
    kept: list[list[float]] = []
    counts = [0] * len(LABELS)
    remaining = list(detections)
    while remaining:
        current = remaining.pop(0)
        index = int(current[5])
        if counts[index] + 1 > LIMITS[index]:
            continue
        kept.append(current)
        counts[index] += 1
        remaining = [item for item in remaining if iou(current, item) < IOU]
    return kept


def predict(session, image: np.ndarray) -> list[list[float]]:
    """整幅图 → 检测框，坐标已换回原图像素。

    必须用 letterbox（等比缩放 + 灰边）而不是直接拉伸：手机截图是 9:19.5，
    强行拉成正方形会把棋盘压扁，模型就找不到棋盘了。
    """
    height, width = image.shape[:2]
    scale = min(IMAGE_SIZE / width, IMAGE_SIZE / height)
    resized = cv2.resize(
        image, (max(1, round(width * scale)), max(1, round(height * scale))), interpolation=cv2.INTER_LINEAR
    )
    canvas = np.full((IMAGE_SIZE, IMAGE_SIZE, 3), 114, dtype=np.uint8)
    offset_x = (IMAGE_SIZE - resized.shape[1]) // 2
    offset_y = (IMAGE_SIZE - resized.shape[0]) // 2
    canvas[offset_y : offset_y + resized.shape[0], offset_x : offset_x + resized.shape[1]] = resized
    tensor = cv2.cvtColor(canvas, cv2.COLOR_BGR2RGB).astype(np.float32) / 255.0
    tensor = np.ascontiguousarray(tensor.transpose(2, 0, 1))[None]
    rows = session.run(["output"], {"images": tensor})[0][0]
    result = []
    for item in filter_rows(rows):
        x0, y0, x1, y1, score, index = item
        result.append(
            [
                (x0 - offset_x) / scale,
                (y0 - offset_y) / scale,
                (x1 - offset_x) / scale,
                (y1 - offset_y) / scale,
                score,
                index,
            ]
        )
    return result


def placements(
    detections: list[list[float]], geometry: tuple[float, float, float, float]
) -> list[tuple[int, int, float, float, int]]:
    """检测框 → [(列, 行, 中心 x, 中心 y, 类别)]：每格只留分数最高的那个，越界丢弃。

    裁剪图已经外扩半格，整张裁剪图正好是 9×10 个方格：按格子取整（floor）即可，
    不用第二次检测到的棋盘框（那个框会带几个像素误差，导致整列偏移）。
    """
    gx0, gy0, cell_x, cell_y = geometry
    taken: set[tuple[int, int]] = set()
    result = []
    for item in detections:
        index = int(item[5])
        if index == BOARD_INDEX:
            continue
        centre_x, centre_y = (item[0] + item[2]) / 2, (item[1] + item[3]) / 2
        col = int((centre_x - gx0) // max(1.0, cell_x))
        row = int((centre_y - gy0) // max(1.0, cell_y))
        if not (0 <= col <= 8 and 0 <= row <= 9) or (col, row) in taken:
            continue
        taken.add((col, row))
        result.append((col, row, centre_x, centre_y, index))
    return result


def to_grid(detections: list[list[float]], geometry: tuple[float, float, float, float]) -> list[list[str]]:
    """(x0, y0, cell_x, cell_y) 与检测框（同一坐标系）→ 10×9 棋盘；`.` 表示空格。"""
    grid = [["."] * 9 for _ in range(10)]
    for col, row, _x, _y, index in placements(detections, geometry):
        grid[row][col] = LABELS[index]
    return grid


def fit_lattice(found: list[tuple[int, int, float, float, int]]) -> tuple[float, float, float, float] | None:
    """用所有棋子的中心位置拟合真实的交叉点网格 (x0, y0, dx, dy)。

    棋盘检测框的边缘和交叉点并不重合（不同皮肤上下留白不同），点击坐标必须用交叉点。
    """
    cols = {item[0] for item in found}
    rows = {item[1] for item in found}
    if len(cols) < 2 or len(rows) < 2:
        return None
    dx, x0 = np.polyfit([item[0] for item in found], [item[2] for item in found], 1)
    dy, y0 = np.polyfit([item[1] for item in found], [item[3] for item in found], 1)
    if dx <= 1 or dy <= 1:
        return None
    return float(x0), float(y0), float(dx), float(dy)


def camp_of(grid: list[list[str]]) -> str:
    """画面下方三行里有谁的老将，就是谁在下方（模型给的是画面朝向）。"""
    bottom = "".join("".join(row) for row in grid[7:])
    top = "".join("".join(row) for row in grid[:3])
    has_red_bottom, has_black_bottom = "K" in bottom, "k" in bottom
    if has_red_bottom and not has_black_bottom:
        return "red"
    if has_black_bottom and not has_red_bottom:
        return "black"
    # 都看不出来时退回「老将不在上方的一方」。
    if "K" in top and "k" not in top:
        return "black"
    return "red"


def orient(grid: list[list[str]], camp: str) -> list[list[str]]:
    """统一成「黑在上 / 我方在下」：红方在下方时本来就是，否则整盘旋转 180°。"""
    if camp == "red":
        return grid
    return [list(reversed(row)) for row in reversed(grid)]


def recognize(frame: np.ndarray, model_path: str, cancel=None) -> dict[str, Any]:
    """设备帧（BGR）→ 棋盘、阵营、棋盘框（归一化）与检测框。"""
    if not isinstance(frame, np.ndarray) or frame.dtype != np.uint8 or frame.ndim != 3 or frame.shape[2] != 3:
        raise ValueError("不支持的设备画面")
    height, width = frame.shape[:2]
    if height * width > MAX_PIXELS or not frame.size:
        raise ValueError("设备画面过大或为空")
    if cancel is not None and cancel.is_set():
        raise RuntimeError("棋盘识别已取消")

    session = session_for(model_path)
    boards = [item for item in predict(session, frame) if int(item[5]) == BOARD_INDEX]
    if not boards:
        raise BoardNotFoundError("画面里没有找到棋盘：请确认棋盘完整可见")
    bx0, by0, bx1, by1 = boards[0][:4]
    board_w, board_h = max(1.0, bx1 - bx0), max(1.0, by1 - by0)

    # 外扩半格再裁剪：棋盘铺满裁剪图，棋子占比更大、更容易认准。
    left = max(0, int(bx0 - board_w / 18))
    top = max(0, int(by0 - board_h / 20))
    right = min(width, int(bx1 + board_w / 18) + 1)
    bottom = min(height, int(by1 + board_h / 20) + 1)
    crop = frame[top:bottom, left:right]
    if crop.size == 0:
        raise ValueError("棋盘区域无效，请重新截图")
    if cancel is not None and cancel.is_set():
        raise RuntimeError("棋盘识别已取消")

    crop_h, crop_w = crop.shape[:2]
    second = predict(session, crop)
    # 裁剪图 = 棋盘交叉点范围 + 四周半格，正好对应 9×10 个方格。
    geometry = (0.0, 0.0, crop_w / 9, crop_h / 10)

    scaled = second
    found = placements(scaled, geometry)
    grid = to_grid(scaled, geometry)
    camp = camp_of(grid)
    lattice = fit_lattice(found)
    if lattice is None:
        lattice = (bx0 - left, by0 - top, board_w / 8, board_h / 9)
    lx0, ly0, ldx, ldy = lattice
    oriented = orient(grid, camp)
    detections = []
    for item in scaled:
        index = int(item[5])
        if index == BOARD_INDEX:
            continue
        detections.append(
            {
                "label": LABELS[index],
                "confidence": round(float(item[4]), 3),
                "box": {
                    "x": (left + item[0]) / width,
                    "y": (top + item[1]) / height,
                    "width": (item[2] - item[0]) / width,
                    "height": (item[3] - item[1]) / height,
                },
            }
        )
    return {
        "board": ["".join(row) for row in oriented],
        "camp": camp,
        "box": {"x": bx0 / width, "y": by0 / height, "width": board_w / width, "height": board_h / height},
        # 交叉点网格（归一化，画面朝向：第 0 列/行在左上）：点击与画面标注都用它。
        "grid": {
            "x0": (left + lx0) / width,
            "y0": (top + ly0) / height,
            "dx": ldx / width,
            "dy": ldy / height,
        },
        "detections": detections,
        "pieces": sum(1 for row in oriented for cell in row if cell != "."),
    }
