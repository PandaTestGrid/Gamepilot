/** 设备画面上的 15×15 交叉点网格：左上交叉点 + 格距（画面像素），纯几何。 */
import { SIZE } from './board';
import type { Point } from './sdk';

export interface Calibration {
  x0: number;
  y0: number;
  dx: number;
  dy: number;
}

/** 网格的间隔数（15 条线 = 14 个间隔）。 */
export const SPANS = SIZE - 1;

/** 还没连设备、没有网格时，虚拟棋盘用的默认网格。 */
export const DEFAULT_VIRTUAL_GRID: Calibration = { x0: 40, y0: 40, dx: 36, dy: 36 };

/** 交叉点 (x, y) 在画面上的中心。 */
export function pointCenter(grid: Calibration, point: Point): Point {
  return { x: grid.x0 + point.x * grid.dx, y: grid.y0 + point.y * grid.dy };
}

export function parseCalibration(value: unknown): Calibration | null {
  if (!value || typeof value !== 'object') return null;
  const record = value as Record<string, unknown>;
  const { x0, y0, dx, dy } = record;
  if (![x0, y0, dx, dy].every((item) => typeof item === 'number' && Number.isFinite(item))) return null;
  if ((dx as number) < 4 || (dy as number) < 4) return null;
  return { x0: x0 as number, y0: y0 as number, dx: dx as number, dy: dy as number };
}

/** 棋盘比例异常：横纵格距相差超过 25%（五子棋盘格子是正方形）。 */
export function gridAbnormal(grid: Pick<Calibration, 'dx' | 'dy'> | null): boolean {
  if (!grid || grid.dx <= 0) return false;
  const ratio = grid.dy / grid.dx;
  return ratio < 0.8 || ratio > 1.25;
}

/** 点击位置落在哪个交叉点上（离交叉点超过半格不算）；用于校准以外的场景。 */
export function pointAt(grid: Calibration, position: Point): Point | null {
  const x = Math.round((position.x - grid.x0) / grid.dx);
  const y = Math.round((position.y - grid.y0) / grid.dy);
  if (x < 0 || x >= SIZE || y < 0 || y >= SIZE) return null;
  return { x, y };
}
