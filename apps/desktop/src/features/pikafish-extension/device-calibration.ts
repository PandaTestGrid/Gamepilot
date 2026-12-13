/**
 * 设备画面里的棋盘标定：只管「画面像素 ⇄ 棋盘格」的纯几何，不碰图像与 RPC。
 *
 * 标定 = 画面里左上角交叉点 + 横向/纵向格距（像素）。棋盘共 9 列 8 格宽、10 行 9 格高。
 * 棋盘索引与 `position.ts` 一致：index = (9 - rank) * 9 + file，0 = a9。
 * 画面里默认红方在下（黑方在上）；`redOnTop` 表示整盘旋转了 180°。
 */
export interface Point {
  x: number;
  y: number;
}

export interface Calibration {
  /** 左上角交叉点（画面像素，不是归一化坐标）。 */
  x0: number;
  y0: number;
  /** 相邻两列/两行交叉点的间距（像素）。 */
  dx: number;
  dy: number;
  /** 画面里红方在上（我方是黑方）。 */
  redOnTop: boolean;
}

/** 还没连设备、没有网格时，虚拟棋盘用的默认网格（红方在下）。 */
export const DEFAULT_VIRTUAL_GRID: Calibration = { x0: 60, y0: 60, dx: 52, dy: 52, redOnTop: false };

export const FILES = 9;
export const RANKS = 10;
export const SQUARES = FILES * RANKS;

/** 棋盘索引 → 画面里的列/行（0 起，左上为 0,0）。旋转 180° 时两个方向都取反。 */
export function squareToCell(index: number, redOnTop: boolean): { col: number; row: number } {
  const file = index % FILES;
  const row = Math.floor(index / FILES);
  return redOnTop ? { col: FILES - 1 - file, row: RANKS - 1 - row } : { col: file, row };
}

/** 由左上、右下两个交叉点算标定；两点必须是「左上 → 右下」。 */
export function calibrationFromCorners(topLeft: Point, bottomRight: Point, redOnTop: boolean): Calibration {
  const dx = (bottomRight.x - topLeft.x) / (FILES - 1);
  const dy = (bottomRight.y - topLeft.y) / (RANKS - 1);
  if (!(dx >= 4) || !(dy >= 4)) throw Error('请依次点棋盘左上和右下的交叉点');
  return { x0: topLeft.x, y0: topLeft.y, dx, dy, redOnTop };
}

export function cellCenter(calibration: Calibration, col: number, row: number): Point {
  return { x: calibration.x0 + col * calibration.dx, y: calibration.y0 + row * calibration.dy };
}

export function squareCenter(calibration: Calibration, index: number): Point {
  const { col, row } = squareToCell(index, calibration.redOnTop);
  return cellCenter(calibration, col, row);
}

/** 读取存档里的标定；任何字段不合法就当没有标定。 */
export function parseCalibration(value: unknown): Calibration | null {
  if (!value || typeof value !== 'object') return null;
  const record = value as Record<string, unknown>;
  const numbers = [record.x0, record.y0, record.dx, record.dy];
  if (!numbers.every((item) => typeof item === 'number' && Number.isFinite(item))) return null;
  const [x0, y0, dx, dy] = numbers as number[];
  if (x0! < 0 || y0! < 0 || dx! < 4 || dy! < 4 || dx! > 4000 || dy! > 4000) return null;
  return { x0: x0!, y0: y0!, dx: dx!, dy: dy!, redOnTop: record.redOnTop === true };
}
