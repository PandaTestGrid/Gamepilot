"""合成「手机五子棋 / 围棋截图」：给 test_gomokuvision、test_govision 用（线数 size 可调，默认 15）。

尽量贴近真机：网格线/棋子都是解析抗锯齿（像素覆盖率），格距与偏移是非整数，棋子带径向渐变、高光与柔和投影，
棋盘有木纹/噪声和不同底色，周围有 UI（头像、文字、按钮、分割线），最后整幅图轻微模糊、加噪声并走一遍 JPEG。
坐标约定与识别器输出一致：像素 i 覆盖连续区间 [i, i+1)，网格线中心用连续坐标。
"""

from __future__ import annotations

from dataclasses import dataclass

import cv2
import numpy as np

SIZE = 15

#: 星位（列, 行）：五子棋 15 线 5 点；围棋 19 线 9 点、13 线 5 点、9 线 5 点。
STAR_POINTS = {
    15: ((3, 3), (3, 11), (7, 7), (11, 3), (11, 11)),
    19: tuple((i, j) for i in (3, 9, 15) for j in (3, 9, 15)),
    13: ((3, 3), (3, 9), (6, 6), (9, 3), (9, 9)),
    9: ((2, 2), (2, 6), (4, 4), (6, 2), (6, 6)),
}

#: 底色（RGB）与线条颜色：浅木、深木、绿色、灰色。
PALETTES = {
    "light": ((236, 200, 140), (35, 28, 20)),
    "dark": ((150, 100, 58), (22, 14, 8)),
    "green": ((112, 172, 104), (22, 40, 22)),
    "gray": ((178, 178, 178), (30, 30, 30)),
}

#: 不参与五子棋的随机抽样：很浅的底色（白子几乎不比底色亮）。
EXTRA_PALETTES = {"pale": ((242, 238, 226), (60, 56, 50))}


@dataclass
class Scene:
    frame: np.ndarray
    board: list[str]
    x0: float
    y0: float
    dx: float
    dy: float

    @property
    def stones(self) -> int:
        return sum(row.count("x") + row.count("o") for row in self.board)


def coverage(pixels: np.ndarray, low: float, high: float) -> np.ndarray:
    """一维像素 [i, i+1) 与区间 [low, high] 的重叠长度（0~1）。"""
    return np.clip(np.minimum(pixels + 1.0, high) - np.maximum(pixels, low), 0.0, 1.0)


def blend(image: np.ndarray, alpha: np.ndarray, colour) -> None:
    colour = np.asarray(colour, np.float32)
    image[:] = image * (1 - alpha[..., None]) + colour * alpha[..., None]


def wood(rng, height: int, width: int, base, vertical: bool) -> np.ndarray:
    """木纹：沿一个方向拉长的低频噪声 + 细噪声 + 缓慢的明暗渐变。"""
    noise = rng.normal(size=(height, width)).astype(np.float32)
    sigma = (1.0, 45.0) if not vertical else (45.0, 1.0)
    grain = cv2.GaussianBlur(noise, (0, 0), sigmaX=sigma[1], sigmaY=sigma[0])
    grain /= max(float(grain.std()), 1e-6)
    streak = rng.uniform(4.0, 11.0)
    fine = rng.normal(scale=rng.uniform(1.0, 3.0), size=(height, width)).astype(np.float32)
    ramp = np.linspace(-1, 1, width, dtype=np.float32)[None, :] * rng.uniform(-8, 8)
    shade = grain * streak + fine + ramp
    return np.clip(np.asarray(base, np.float32)[None, None, :] + shade[..., None], 0, 255)


def grow_blob(rng, seed: tuple[int, int], count: int, size: int, taken: set) -> list[tuple[int, int]]:
    """从种子格出发沿四邻域随机生长出一块连通的 count 个格（避开 taken）。"""
    blob = [seed]
    while len(blob) < count:
        frontier = [
            (x + dx, y + dy)
            for x, y in blob
            for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1))
            if 0 <= x + dx < size
            and 0 <= y + dy < size
            and (x + dx, y + dy) not in blob
            and (x + dx, y + dy) not in taken
        ]
        if not frontier:
            break
        blob.append(frontier[int(rng.integers(len(frontier)))])
    return blob


def blocks_layout(rng, count: int, size: int) -> dict[tuple[int, int], str]:
    """围棋的大块棋：一大块黑与一大块白紧挨着（多数格四邻都是同色），剩下的棋子散落在周围，可能靠边/贴角。"""
    cells: dict[tuple[int, int], str] = {}
    big = max(2, count // 3)
    seed = (int(rng.integers(0, size)), int(rng.integers(0, size)))
    black = grow_blob(rng, seed, big, size, set())
    taken = set(black)
    border = [c for x, y in black for c in ((x + 1, y), (x - 1, y), (x, y + 1), (x, y - 1))]
    border = [c for c in border if 0 <= c[0] < size and 0 <= c[1] < size and c not in taken]
    start = border[int(rng.integers(len(border)))] if border else seed
    white = grow_blob(rng, start, big, size, taken) if start not in taken else []
    cells.update({c: "x" for c in black})
    cells.update({c: "o" for c in white})
    rest = [(x, y) for x in range(size) for y in range(size) if (x, y) not in cells]
    for index in rng.permutation(len(rest))[: max(0, count - len(cells))]:
        cells[rest[int(index)]] = "x" if rng.integers(2) else "o"
    return cells


def ko_layout(rng, count: int, size: int) -> dict[tuple[int, int], str]:
    """打劫形：黑白各三子围成一个空点（劫点），再散落一些棋子。"""
    x, y = int(rng.integers(1, size - 3)), int(rng.integers(1, size - 3))
    cells = {
        (x + 1, y): "x", (x, y + 1): "x", (x + 1, y + 2): "x", (x + 2, y + 1): "o",
        (x + 2, y): "o", (x + 3, y + 1): "o", (x + 2, y + 2): "o", (x + 1, y + 1): "x",
    }  # fmt: skip
    del cells[(x + 1, y + 1)]
    rest = [(i, j) for i in range(size) for j in range(size) if (i, j) not in cells and (i, j) != (x + 1, y + 1)]
    for index in rng.permutation(len(rest))[: max(0, count - len(cells))]:
        cells[rest[int(index)]] = "x" if rng.integers(2) else "o"
    return cells


def stone_layout(rng, count: int, mode: str, size: int = SIZE) -> dict[tuple[int, int], str]:
    cells: dict[tuple[int, int], str] = {}
    order: list[tuple[int, int]] = []
    if mode == "blocks":
        return blocks_layout(rng, count, size)
    if mode == "ko":
        return ko_layout(rng, count, size)
    if mode == "edge":
        # 贴边/贴角：只在最外两圈随机放棋子。
        ring = [(i, j) for i in range(size) for j in range(size) if min(i, j, size - 1 - i, size - 1 - j) <= 1]
        for p in rng.permutation(len(ring))[:count]:
            cells[ring[int(p)]] = "x" if rng.integers(2) else "o"
        return cells
    if mode == "cluster":
        low = max(1, round(size * 4 / 15))
        cx, cy = rng.integers(low, size - low, size=2)
        order.append((int(cx), int(cy)))
        while len(order) < count:
            px, py = order[int(rng.integers(len(order)))]
            nx, ny = px + int(rng.integers(-1, 2)), py + int(rng.integers(-1, 2))
            if 0 <= nx < size and 0 <= ny < size and (nx, ny) not in order:
                order.append((nx, ny))
    elif mode == "rows":
        while len(order) < count:
            x, y = int(rng.integers(0, size - 4)), int(rng.integers(0, size))
            vertical = bool(rng.integers(2))
            for k in range(5):
                cell = (y, x + k) if vertical else (x + k, y)
                if cell not in order and len(order) < count:
                    order.append(cell)
    else:
        picks = rng.permutation(size * size)[:count]
        order = [(int(p) % size, int(p) // size) for p in picks]
    for index, cell in enumerate(order[:count]):
        cells[cell] = "x" if index % 2 == 0 else "o"
    return cells


def draw_lines(image, rng, x0, y0, dx, dy, ink, width_scale, size=SIZE):
    """size×size 网格线：解析抗锯齿，外框略粗。"""
    height, width = image.shape[:2]
    rows = np.arange(height, dtype=np.float32)
    cols = np.arange(width, dtype=np.float32)
    alpha = np.zeros((height, width), np.float32)
    thin = float(np.clip(dx * 0.03 * width_scale, 1.0, 2.6))
    for k in range(size):
        w = thin * (1.7 if k in (0, size - 1) else 1.0)
        cy = y0 + dy * k
        h_cov = (
            coverage(rows, cy - w / 2, cy + w / 2)[:, None]
            * coverage(cols, x0 - thin / 2, x0 + (size - 1) * dx + thin / 2)[None, :]
        )
        cx = x0 + dx * k
        v_cov = (
            coverage(cols, cx - w / 2, cx + w / 2)[None, :]
            * coverage(rows, y0 - thin / 2, y0 + (size - 1) * dy + thin / 2)[:, None]
        )
        alpha = np.maximum(alpha, np.maximum(h_cov, v_cov))
    blend(image, alpha * 0.92, ink)
    return thin


def draw_disc(image, centre_x, centre_y, radius, colour, strength=1.0):
    height, width = image.shape[:2]
    x_low, x_high = max(0, int(centre_x - radius - 2)), min(width, int(centre_x + radius + 3))
    y_low, y_high = max(0, int(centre_y - radius - 2)), min(height, int(centre_y + radius + 3))
    yy, xx = np.mgrid[y_low:y_high, x_low:x_high].astype(np.float32)
    distance = np.hypot(xx + 0.5 - centre_x, yy + 0.5 - centre_y)
    alpha = np.clip(radius + 0.5 - distance, 0, 1) * strength
    view = image[y_low:y_high, x_low:x_high]
    blend(view, alpha, colour)


def draw_stone(image, cx, cy, radius, black: bool):
    height, width = image.shape[:2]
    x_low, x_high = max(0, int(cx - radius - 2)), min(width, int(cx + radius + 3))
    y_low, y_high = max(0, int(cy - radius - 2)), min(height, int(cy + radius + 3))
    yy, xx = np.mgrid[y_low:y_high, x_low:x_high].astype(np.float32)
    px, py = xx + 0.5 - cx, yy + 0.5 - cy
    distance = np.hypot(px, py)
    alpha = np.clip(radius + 0.5 - distance, 0, 1)
    glow = np.hypot(px + 0.3 * radius, py + 0.3 * radius) / (1.3 * radius)
    if black:
        luminance = 16 + 42 * np.clip(1 - glow, 0, 1) ** 1.5
        spot = 105 * np.exp(-((np.hypot(px + 0.38 * radius, py + 0.38 * radius) / (0.2 * radius)) ** 2))
        luminance = luminance + spot
        colour = np.stack([luminance * 1.04, luminance, luminance * 0.96], axis=-1)
    else:
        luminance = 252 - 34 * np.clip(glow, 0, 1) ** 2
        rim = np.clip(1 - np.abs(distance - (radius - 0.6)) / 1.4, 0, 1) * 0.22
        luminance = luminance * (1 - rim) + 150 * rim
        colour = np.stack([luminance * 0.97, luminance * 0.99, luminance], axis=-1)
    view = image[y_low:y_high, x_low:x_high]
    view[:] = view * (1 - alpha[..., None]) + colour * alpha[..., None]


def draw_marker(image, cx, cy, dx, kind: str):
    red = (40, 40, 232)
    if kind == "dot":
        draw_disc(image, cx, cy, max(2.0, 0.14 * dx), red)
    elif kind == "ring":
        radius = 0.27 * dx
        height, width = image.shape[:2]
        x_low, x_high = max(0, int(cx - radius - 4)), min(width, int(cx + radius + 5))
        y_low, y_high = max(0, int(cy - radius - 4)), min(height, int(cy + radius + 5))
        yy, xx = np.mgrid[y_low:y_high, x_low:x_high].astype(np.float32)
        distance = np.hypot(xx + 0.5 - cx, yy + 0.5 - cy)
        half = max(1.0, 0.04 * dx)
        alpha = np.clip(half + 0.5 - np.abs(distance - radius), 0, 1)
        blend(image[y_low:y_high, x_low:x_high], alpha, red)
    else:
        size = 0.2 * dx
        patch = np.zeros((int(4 * dx), int(4 * dx)), np.uint8)
        origin_x, origin_y = cx - int(cx) + 2 * dx, cy - int(cy) + 2 * dx
        points = np.array(
            [
                [origin_x, origin_y - size],
                [origin_x - size * 0.9, origin_y + size * 0.7],
                [origin_x + size * 0.9, origin_y + size * 0.7],
            ]
        )
        cv2.fillConvexPoly(patch, np.round(points * 16).astype(np.int32), 255, cv2.LINE_AA, shift=4)
        x_low, y_low = int(cx) - int(2 * dx), int(cy) - int(2 * dx)
        view = image[max(0, y_low) : y_low + patch.shape[0], max(0, x_low) : x_low + patch.shape[1]]
        crop = patch[max(0, -y_low) :, max(0, -x_low) :][: view.shape[0], : view.shape[1]]
        blend(view, crop.astype(np.float32) / 255.0, red)


def draw_labels(image, x0, y0, dx, dy, size=SIZE):
    """棋盘四周的坐标字母/数字（A…、1…size）。"""
    mask = np.zeros(image.shape[:2], np.uint8)
    scale = max(0.4, 0.3 * dx / 22.0)
    for k in range(size):
        letter = chr(ord("A") + k)
        (tw, th), _ = cv2.getTextSize(letter, cv2.FONT_HERSHEY_SIMPLEX, scale, 1)
        cx = x0 + dx * k
        cv2.putText(
            mask,
            letter,
            (int(cx - tw / 2), int(y0 - 0.45 * dy + th / 2)),
            cv2.FONT_HERSHEY_SIMPLEX,
            scale,
            255,
            1,
            cv2.LINE_AA,
        )
        number = str(k + 1)
        (tw, th), _ = cv2.getTextSize(number, cv2.FONT_HERSHEY_SIMPLEX, scale, 1)
        cy = y0 + dy * k
        cv2.putText(
            mask,
            number,
            (int(x0 - 0.5 * dx - tw / 2), int(cy + th / 2)),
            cv2.FONT_HERSHEY_SIMPLEX,
            scale,
            255,
            1,
            cv2.LINE_AA,
        )
    blend(image, mask.astype(np.float32) / 255.0 * 0.85, (50, 40, 30))


def paint_ui(width: int, height: int, rng, top: int, bottom: int) -> np.ndarray:
    """棋盘上下的 UI：头像、文字、按钮、分割线；top/bottom 是棋盘占用的行范围。返回 float32 画布。"""
    dark_ui = bool(rng.integers(2))
    top_colour = rng.integers(20, 90, size=3) if dark_ui else rng.integers(170, 240, size=3)
    bottom_colour = rng.integers(20, 90, size=3) if dark_ui else rng.integers(170, 240, size=3)
    ramp = np.linspace(0, 1, height, dtype=np.float32)[:, None, None]
    canvas = (top_colour[None, None, :] * (1 - ramp) + bottom_colour[None, None, :] * ramp).repeat(width, axis=1)
    canvas = np.ascontiguousarray(canvas.astype(np.uint8))
    text_colour = (240, 240, 240) if dark_ui else (40, 40, 40)
    font = cv2.FONT_HERSHEY_SIMPLEX
    if top > 220:
        for cx in (150, width - 150):
            cv2.circle(canvas, (cx, top // 2), 62, (200, 160, 90) if cx < 500 else (90, 130, 210), -1, cv2.LINE_AA)
            cv2.circle(canvas, (cx, top // 2), 62, text_colour, 3, cv2.LINE_AA)
        cv2.putText(canvas, "PLAYER 01", (230, top // 2 + 10), font, 1.1, text_colour, 2, cv2.LINE_AA)
        cv2.putText(canvas, "00:48", (width // 2 - 70, top // 2 + 70), font, 1.6, text_colour, 3, cv2.LINE_AA)
        cv2.line(canvas, (0, top - 14), (width, top - 14), text_colour, int(rng.integers(1, 4)), cv2.LINE_AA)
    if height - bottom > 260:
        for k in range(4):
            x = 60 + k * (width - 120) // 4
            cv2.rectangle(canvas, (x, bottom + 70), (x + (width - 120) // 4 - 30, bottom + 190), (150, 150, 150), -1)
            cv2.putText(
                canvas,
                ("UNDO", "HINT", "DRAW", "QUIT")[k],
                (x + 25, bottom + 145),
                font,
                1.0,
                (30, 30, 30),
                2,
                cv2.LINE_AA,
            )
        cv2.line(canvas, (0, bottom + 24), (width, bottom + 24), text_colour, int(rng.integers(1, 4)), cv2.LINE_AA)
    return canvas.astype(np.float32)


def finish(image, rng, quality: int | None = None, blur: float | None = None, noise: float = 1.5):
    """屏幕截图后处理：轻微模糊 + 传感器噪声 + JPEG 压缩伪影。"""
    blurred = cv2.GaussianBlur(image, (0, 0), float(rng.uniform(0.4, 0.9)) if blur is None else blur)
    noisy = blurred + rng.normal(scale=noise, size=blurred.shape).astype(np.float32)
    clipped = np.clip(noisy, 0, 255).astype(np.uint8)
    quality = int(rng.integers(55, 92)) if quality is None else quality
    ok, encoded = cv2.imencode(".jpg", clipped, [cv2.IMWRITE_JPEG_QUALITY, quality])
    assert ok
    return cv2.imdecode(encoded, cv2.IMREAD_COLOR)


def render_scene(
    seed: int,
    *,
    palette: str | None = None,
    dx: float | None = None,
    stones: int | None = None,
    mode: str | None = None,
    labels: bool | None = None,
    marker: bool | None = None,
    width: int = 1080,
    height: int = 1920,
    stars: bool = True,
    size: int = SIZE,
    layout: dict[tuple[int, int], str] | None = None,
    radius: float | None = None,
    star_scale: float = 1.0,
    line_alpha: float = 1.0,
    quality: int | None = None,
    blur: float | None = None,
    noise: float = 1.5,
) -> Scene:
    rng = np.random.default_rng(seed)
    palette = palette or str(rng.choice(sorted(PALETTES)))
    base_rgb, ink_rgb = (PALETTES | EXTRA_PALETTES)[palette]
    base = base_rgb[::-1]
    ink = tuple(np.array(ink_rgb[::-1], np.float32) * line_alpha + np.array(base, np.float32) * (1 - line_alpha))
    labels = bool(rng.integers(2)) if labels is None else labels
    marker = True if marker is None else marker
    dx = float(rng.uniform(30, 70)) if dx is None else dx
    margin_factor = 0.9 if labels else 0.65
    # 保证 15 条线 + 边距放得进画面。
    dx = min(dx, (width - 20) / (size - 1 + 2 * margin_factor))
    dy = dx * float(1 + rng.uniform(-0.004, 0.004))
    margin_x, margin_y = margin_factor * dx, margin_factor * dy
    board_w, board_h = (size - 1) * dx + 2 * margin_x, (size - 1) * dy + 2 * margin_y
    left = float(rng.uniform(5, max(6.0, width - board_w - 5)))
    free = height - board_h
    top = float(rng.uniform(min(free * 0.15, 260), max(min(free * 0.15, 260) + 1, free * 0.85)))
    x0, y0 = left + margin_x, top + margin_y

    canvas = paint_ui(width, height, rng, int(top), int(top + board_h))
    bx0, by0, bx1, by1 = int(left), int(top), int(left + board_w) + 1, int(top + board_h) + 1
    region = wood(rng, by1 - by0, bx1 - bx0, base, vertical=bool(rng.integers(4) == 0))
    canvas[by0:by1, bx0:bx1] = region
    frame_colour = np.asarray(base, np.float32) * 0.55
    cv2.rectangle(canvas, (bx0, by0), (bx1 - 1, by1 - 1), tuple(float(v) for v in frame_colour), 3, cv2.LINE_AA)
    thin = draw_lines(canvas, rng, x0, y0, dx, dy, ink, 1.0, size)
    if stars:
        for i, j in STAR_POINTS[size]:
            draw_disc(canvas, x0 + i * dx, y0 + j * dy, max(1.8, 0.1 * dx * star_scale), ink)
    if labels:
        draw_labels(canvas, x0, y0, dx, dy, size)

    count = int(rng.integers(0, 61)) if stones is None else stones
    mode = mode or str(rng.choice(["scatter", "cluster", "rows"]))
    cells = stone_layout(rng, count, mode, size) if layout is None else layout
    radius = float(rng.uniform(0.42, 0.48)) * dx if radius is None else radius * dx
    # 棋子投影：整体偏移 + 柔和模糊，先画投影再画棋子。
    shadow_layer = np.zeros(canvas.shape[:2], np.float32)
    for i, j in cells:
        yy0, xx0 = int(y0 + j * dy - radius - 6), int(x0 + i * dx - radius - 6)
        box = int(2 * radius + 14)
        gy, gx = np.mgrid[yy0 : yy0 + box, xx0 : xx0 + box].astype(np.float32)
        d = np.hypot(gx + 0.5 - (x0 + i * dx + 0.07 * dx), gy + 0.5 - (y0 + j * dy + 0.1 * dx))
        shadow_layer[yy0 : yy0 + box, xx0 : xx0 + box] = np.maximum(
            shadow_layer[yy0 : yy0 + box, xx0 : xx0 + box], np.clip(radius * 1.02 + 0.5 - d, 0, 1)
        )
    shadow_layer = cv2.GaussianBlur(shadow_layer, (0, 0), max(1.0, 0.05 * dx))
    canvas *= (1 - 0.38 * shadow_layer)[..., None]
    for (i, j), colour in cells.items():
        draw_stone(canvas, x0 + i * dx, y0 + j * dy, radius, colour == "x")
    if marker and cells:
        keys = sorted(cells)
        i, j = keys[int(rng.integers(len(keys)))]
        draw_marker(canvas, x0 + i * dx, y0 + j * dy, dx, str(rng.choice(["dot", "ring", "triangle"])))
    del thin
    board = ["".join(cells.get((i, j), ".") for i in range(size)) for j in range(size)]
    return Scene(finish(canvas, rng, quality, blur, noise), board, x0, y0, dx, dy)


def render_ui(seed: int, *, width: int = 1080, height: int = 1920, wood_panel: bool = False) -> np.ndarray:
    """没有棋盘的纯 UI 画面：渐变背景、头像、列表行、按钮网格；可选一块没有网格的木纹面板。"""
    rng = np.random.default_rng(seed)
    canvas = paint_ui(width, height, rng, 400, height - 400)
    font = cv2.FONT_HERSHEY_SIMPLEX
    if wood_panel:
        base = PALETTES["light"][0][::-1]
        canvas[420 : height - 420, 40 : width - 40] = wood(rng, height - 840, width - 80, base, False)
    canvas = np.ascontiguousarray(np.clip(canvas, 0, 255).astype(np.uint8))
    for k in range(8):
        y = 450 + k * 120
        cv2.line(canvas, (60, y), (width - 60, y), (120, 120, 120), 2, cv2.LINE_AA)
        cv2.circle(canvas, (130, y + 55), 38, (160, 120, 200), -1, cv2.LINE_AA)
        cv2.putText(canvas, f"ROOM {1000 + k} 2/2", (200, y + 70), font, 1.1, (230, 230, 230), 2, cv2.LINE_AA)
    return finish(canvas, rng)
