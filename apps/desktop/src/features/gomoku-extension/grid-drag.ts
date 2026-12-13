/** 校准时的网格拖动：拖中间整体移动，拖四个角缩放（对角固定），空白处拖出矩形新建。 */
import { SPANS, type Calibration } from './grid';
import type { Point } from './sdk';

export type DragMode = 'move' | 'tl' | 'tr' | 'bl' | 'br';

const MIN_CELL = 4;
/** 在空白处拖出一个矩形 → 网格（矩形四角就是棋盘四个角的交叉点）。过小返回 null。 */
export function createGrid(from: Point, to: Point): Calibration | null {
  const dx = Math.abs(to.x - from.x) / SPANS;
  const dy = Math.abs(to.y - from.y) / SPANS;
  if (dx < MIN_CELL || dy < MIN_CELL) return null;
  const x0 = to.x >= from.x ? from.x : from.x - SPANS * dx;
  const y0 = to.y >= from.y ? from.y : from.y - SPANS * dy;
  return { x0, y0, dx, dy };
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
  const right = start.x0 + SPANS * start.dx;
  const bottom = start.y0 + SPANS * start.dy;
  if (mode === 'move') return { ...start, x0: start.x0 + (to.x - from.x), y0: start.y0 + (to.y - from.y) };
  const { x, y } = to;
  let next: Calibration;
  if (mode === 'tl') next = { x0: x, y0: y, dx: (right - x) / SPANS, dy: (bottom - y) / SPANS };
  else if (mode === 'tr') next = { x0: left, y0: y, dx: (x - left) / SPANS, dy: (bottom - y) / SPANS };
  else if (mode === 'bl') next = { x0: x, y0: top, dx: (right - x) / SPANS, dy: (y - top) / SPANS };
  else next = { x0: left, y0: top, dx: (x - left) / SPANS, dy: (y - top) / SPANS };
  if (keepRatio) {
    const scale = (next.dx / start.dx + next.dy / start.dy) / 2;
    const dx = start.dx * scale;
    const dy = start.dy * scale;
    const x0 = mode === 'tl' || mode === 'bl' ? right - SPANS * dx : left;
    const y0 = mode === 'tl' || mode === 'tr' ? bottom - SPANS * dy : top;
    next = { x0, y0, dx, dy };
  }
  return next.dx >= MIN_CELL && next.dy >= MIN_CELL ? next : null;
}

/** 指针落在哪：四个角附近 → 缩放；网格范围内（外扩半格）→ 整体移动；其它 → null（在空白处拖出新网格）。 */
export function hitGrid(grid: Calibration, point: Point, radius: number): DragMode | null {
  const left = grid.x0;
  const top = grid.y0;
  const right = grid.x0 + SPANS * grid.dx;
  const bottom = grid.y0 + SPANS * grid.dy;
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
