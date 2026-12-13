/**
 * 围棋棋盘：9 / 13 / 19 路正方形，下标 = y * size + x（行 0 在最上、列 0 在最左），纯函数。
 * 棋盘的路数就是 √格数，不另存。
 */
import type { Point } from './sdk';

export const SIZES = [9, 13, 19] as const;
export type Size = (typeof SIZES)[number];
export const DEFAULT_SIZE: Size = 19;

export type Side = 'black' | 'white';
export type Cell = Side | null;
export type Board = readonly Cell[];

/** GTP 列字母：跳过 I。 */
const LETTERS = 'ABCDEFGHJKLMNOPQRST';

export function opposite(side: Side): Side {
  return side === 'black' ? 'white' : 'black';
}

export function isSize(value: number): value is Size {
  return (SIZES as readonly number[]).includes(value);
}

export function emptyBoard(size: number = DEFAULT_SIZE): Cell[] {
  return Array.from({ length: size * size }, () => null);
}

export function sizeOf(board: Board): number {
  return Math.round(Math.sqrt(board.length));
}

export function indexOf(point: Point, size: number): number {
  return point.y * size + point.x;
}

export function pointOf(index: number, size: number): Point {
  return { x: index % size, y: Math.floor(index / size) };
}

/** 落点记号（GTP 风格）：列字母（跳过 I）+ 行号（自下而上，从 1 起），如 19 路的 Q16、D4。 */
export function notation(point: Point, size: number): string {
  return `${LETTERS[point.x] ?? '?'}${size - point.y}`;
}

/** 一手棋的记号；虚着显示「虚着」。 */
export function moveNotation(move: Point | 'pass', size: number): string {
  return move === 'pass' ? '虚着' : notation(move, size);
}

/** 引擎和识别返回的行字符串（`.` 空 `x` 黑 `o` 白）→ 棋盘；必须是 9/13/19 路的正方形。 */
export function boardFromRows(rows: readonly string[]): Cell[] {
  const size = rows.length;
  if (!isSize(size) || rows.some((row) => row.length !== size)) throw Error('棋盘格式不对');
  const board: Cell[] = [];
  for (const row of rows) {
    for (const char of row) board.push(char === 'x' ? 'black' : char === 'o' ? 'white' : null);
  }
  return board;
}

export function rowsFromBoard(board: Board): string[] {
  const size = sizeOf(board);
  const rows: string[] = [];
  for (let y = 0; y < size; y += 1) {
    let row = '';
    for (let x = 0; x < size; x += 1) {
      const cell = board[y * size + x];
      row += cell === 'black' ? 'x' : cell === 'white' ? 'o' : '.';
    }
    rows.push(row);
  }
  return rows;
}

/** 局面的标识（`轮到谁:棋盘`）：自动落子只在棋盘仍等于最近一次识别时才出手。 */
export function positionKey(board: Board, side: Side): string {
  return `${side}:${rowsFromBoard(board).join('|')}`;
}

export function stoneCounts(board: Board): { black: number; white: number } {
  let black = 0;
  let white = 0;
  for (const cell of board) {
    if (cell === 'black') black += 1;
    else if (cell === 'white') white += 1;
  }
  return { black, white };
}

export function samePlacement(left: Board, right: Board): boolean {
  return left.length === right.length && left.every((cell, index) => cell === right[index]);
}

/** 局面能不能交给引擎：路数必须是 9/13/19。 */
export function positionProblem(board: Board): string | null {
  return isSize(sizeOf(board)) && sizeOf(board) ** 2 === board.length ? null : '棋盘路数不对';
}

/** 星位：19 路 9 个，13 路和 9 路各 5 个。 */
export function starPoints(size: number): Point[] {
  const near = size === 9 ? 2 : 3;
  const far = size - 1 - near;
  const mid = (size - 1) / 2;
  const corners = [
    { x: near, y: near },
    { x: far, y: near },
    { x: near, y: far },
    { x: far, y: far },
  ];
  if (size === 19) {
    return [...corners, { x: mid, y: near }, { x: mid, y: far }, { x: near, y: mid }, { x: far, y: mid }, { x: mid, y: mid }];
  }
  return [...corners, { x: mid, y: mid }];
}

/**
 * 两个局面之间新落的棋子：恰好一颗「原来是空、现在有子」的点，就是最后一手；
 * 其它情况（0 颗：提子后看不出 / 多颗：中间画面或识别抖动）返回 null。
 */
export function arrivedStone(previous: Board | null, next: Board): { point: Point; side: Side } | null {
  if (!previous || previous.length !== next.length) return null;
  const size = sizeOf(next);
  let found: { point: Point; side: Side } | null = null;
  for (let index = 0; index < next.length; index += 1) {
    const now = next[index];
    if (!now || previous[index] === now) continue;
    // 同一格颜色变了（被提后立刻又落子的对手子）也算「新子」。
    if (found) return null;
    found = { point: pointOf(index, size), side: now };
  }
  return found;
}

/** 轮到谁：最后落子的对手；看不出最后一手时沿用 `fallback`。 */
export function inferTurn(previous: Board | null, next: Board, fallback: Side): Side {
  const arrived = arrivedStone(previous, next);
  return arrived ? opposite(arrived.side) : fallback;
}

/** 第一次看到的局面没有历史：空盘黑先；否则黑子不多于白子轮黑，多了就轮白（有提子或让子时可能不准，可手动切换）。 */
export function guessTurn(board: Board): Side {
  const { black, white } = stoneCounts(board);
  return black > white ? 'white' : 'black';
}
