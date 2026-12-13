/** 设备画面上的 N×N 交叉点网格（N = 9/13/19）：左上交叉点 + 格距（画面像素），纯几何。 */
import type { Point } from './sdk';

export interface Calibration {
  x0: number;
  y0: number;
  dx: number;
  dy: number;
}

/** 网格的间隔数（N 条线 = N-1 个间隔）。 */
export function spans(size: number): number {
  return size - 1;
}

/** 还没连设备、没有网格时，虚拟棋盘用的默认网格（按路数取格距，让整盘大小差不多）。 */
export function defaultGrid(size: number): Calibration {
  const cell = 684 / (size - 1);
  return { x0: 40, y0: 40, dx: cell, dy: cell };
}

/** 交叉点 (x, y) 在画面上的中心。 */
export function pointCenter(grid: Calibration, point: Point): Point {
  return { x: grid.x0 + point.x * grid.dx, y: grid.y0 + point.y * grid.dy };
}

export function parseCalibration(value: unknown): Calibration | null {
  if (!value || typeof value !== 'object') return null;
  const { x0, y0, dx, dy } = value as Record<string, unknown>;
  if (![x0, y0, dx, dy].every((item) => typeof item === 'number' && Number.isFinite(item))) return null;
  if ((dx as number) < 4 || (dy as number) < 4) return null;
  return { x0: x0 as number, y0: y0 as number, dx: dx as number, dy: dy as number };
}

/** 棋盘比例异常：横纵格距相差超过 25%（围棋盘格子是正方形）。 */
export function gridAbnormal(grid: Pick<Calibration, 'dx' | 'dy'> | null): boolean {
  if (!grid || grid.dx <= 0) return false;
  const ratio = grid.dy / grid.dx;
  return ratio < 0.8 || ratio > 1.25;
}
