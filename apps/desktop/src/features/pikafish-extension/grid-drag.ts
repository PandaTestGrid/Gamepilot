/** 网格拖动的纯几何：拖中间整体移动，拖四个角缩放（对角固定）。 */
import { FILES, RANKS, type Calibration, type Point } from './device-calibration';

export type DragMode = 'move' | 'tl' | 'tr' | 'bl' | 'br';

const MIN_CELL = 4;
const COLS = FILES - 1;
const ROWS = RANKS - 1;

/** 在空白处拖出一个矩形 → 网格（矩形四角就是棋盘四个角的交叉点）。过小返回 null。 */
export function createGrid(from: Point, to: Point, redOnTop: boolean): Calibration | null {
  const dx = Math.abs(to.x - from.x) / COLS;
  const dy = Math.abs(to.y - from.y) / ROWS;
  if (dx < MIN_CELL || dy < MIN_CELL) return null;
  // 从哪个角开始拖都行：按起点方向放置，左上角永远是 (x0, y0)。
  const x0 = to.x >= from.x ? from.x : from.x - COLS * dx;
  const y0 = to.y >= from.y ? from.y : from.y - ROWS * dy;
  return { x0, y0, dx, dy, redOnTop };
}

/**
 * 拖动起点网格 + 起点/当前指针位置 → 新网格；缩放时对角固定。过小返回 null。
 * `keepRatio`：拖角时横纵格距按原来的比例一起缩放（按住 Shift）；默认自由拉伸，拖到哪里就是哪里。
 */
export function dragGrid(
  mode: DragMode,
  start: Calibration,
  from: Point,
  to: Point,
  keepRatio = false,
): Calibration | null {
  const left = start.x0;
  const top = start.y0;
  const right = start.x0 + COLS * start.dx;
  const bottom = start.y0 + ROWS * start.dy;
  if (mode === 'move') return { ...start, x0: start.x0 + (to.x - from.x), y0: start.y0 + (to.y - from.y) };
  const x = to.x;
  const y = to.y;
  let next: Calibration;
  if (mode === 'tl') next = { ...start, x0: x, y0: y, dx: (right - x) / COLS, dy: (bottom - y) / ROWS };
  else if (mode === 'tr') next = { ...start, y0: y, dx: (x - left) / COLS, dy: (bottom - y) / ROWS };
  else if (mode === 'bl') next = { ...start, x0: x, dx: (right - x) / COLS, dy: (y - top) / ROWS };
  else next = { ...start, dx: (x - left) / COLS, dy: (y - top) / ROWS };
  if (keepRatio) {
    const scale = (next.dx / start.dx + next.dy / start.dy) / 2;
    const dx = start.dx * scale;
    const dy = start.dy * scale;
    // 固定的是拖动角的对角。
    const x0 = mode === 'tl' || mode === 'bl' ? right - COLS * dx : left;
    const y0 = mode === 'tl' || mode === 'tr' ? bottom - ROWS * dy : top;
    next = { ...start, x0, y0, dx, dy };
  }
  return next.dx >= MIN_CELL && next.dy >= MIN_CELL ? next : null;
}

/**
 * 指针落在哪：四个角附近 → 缩放；网格范围内（外扩半格）→ 整体移动；其它 → null（在空白处拖出新网格）。
 */
export function hitGrid(grid: Calibration, point: Point, radius: number): DragMode | null {
  const left = grid.x0;
  const top = grid.y0;
  const right = grid.x0 + COLS * grid.dx;
  const bottom = grid.y0 + ROWS * grid.dy;
  const corners: [DragMode, number, number][] = [
    ['tl', left, top],
    ['tr', right, top],
    ['bl', left, bottom],
    ['br', right, bottom],
  ];
  for (const [mode, x, y] of corners) {
    if (Math.hypot(point.x - x, point.y - y) <= radius) return mode;
  }
  const insideX = point.x >= left - grid.dx / 2 && point.x <= right + grid.dx / 2;
  const insideY = point.y >= top - grid.dy / 2 && point.y <= bottom + grid.dy / 2;
  return insideX && insideY ? 'move' : null;
}
