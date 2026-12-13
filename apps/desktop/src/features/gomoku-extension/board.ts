/** 五子棋棋盘：15×15，下标 = y * 15 + x（行 0 在最上、列 0 在最左），纯函数。 */
import type { Point } from './sdk';

export const SIZE = 15;
export const CELLS = SIZE * SIZE;

export type Side = 'black' | 'white';
export type Cell = Side | null;
export type Board = readonly Cell[];

const LETTERS = 'ABCDEFGHIJKLMNO';

export function opposite(side: Side): Side {
  return side === 'black' ? 'white' : 'black';
}

export function emptyBoard(): Cell[] {
  return Array.from({ length: CELLS }, () => null);
}

export function indexOf(point: Point): number {
  return point.y * SIZE + point.x;
}

export function pointOf(index: number): Point {
  return { x: index % SIZE, y: Math.floor(index / SIZE) };
}

/** 落点记号：列字母 + 行号（自上而下，从 1 起），如 H8 就是正中的天元。 */
export function notation(point: Point): string {
  return `${LETTERS[point.x] ?? '?'}${point.y + 1}`;
}

/** 引擎和识别返回的 15 行字符串（`.` 空 `x` 黑 `o` 白）→ 棋盘。 */
export function boardFromRows(rows: readonly string[]): Cell[] {
  if (rows.length !== SIZE || rows.some((row) => row.length !== SIZE)) throw Error('棋盘格式不对');
  const board: Cell[] = [];
  for (const row of rows) {
    for (const char of row) board.push(char === 'x' ? 'black' : char === 'o' ? 'white' : null);
  }
  return board;
}

export function rowsFromBoard(board: Board): string[] {
  const rows: string[] = [];
  for (let y = 0; y < SIZE; y += 1) {
    let row = '';
    for (let x = 0; x < SIZE; x += 1) {
      const cell = board[y * SIZE + x];
      row += cell === 'black' ? 'x' : cell === 'white' ? 'o' : '.';
    }
    rows.push(row);
  }
  return rows;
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

/** 黑先：黑白子数相等轮黑，黑多一子轮白；其它情况棋子数不可能成立，返回 null。 */
export function sideToMove(board: Board): Side | null {
  const { black, white } = stoneCounts(board);
  if (black === white) return 'black';
  if (black === white + 1) return 'white';
  return null;
}

export function samePlacement(left: Board, right: Board): boolean {
  return left.length === right.length && left.every((cell, index) => cell === right[index]);
}

const DIRECTIONS: readonly [number, number][] = [
  [1, 0],
  [0, 1],
  [1, 1],
  [1, -1],
];

/** 某一方是否已经有五连（自由规则：五子及以上都算）。 */
export function hasFive(board: Board, side: Side): boolean {
  for (let y = 0; y < SIZE; y += 1) {
    for (let x = 0; x < SIZE; x += 1) {
      if (board[y * SIZE + x] !== side) continue;
      for (const [dx, dy] of DIRECTIONS) {
        let length = 1;
        while (length < 5) {
          const nx = x + dx * length;
          const ny = y + dy * length;
          if (nx < 0 || nx >= SIZE || ny < 0 || ny >= SIZE || board[ny * SIZE + nx] !== side) break;
          length += 1;
        }
        if (length >= 5) return true;
      }
    }
  }
  return false;
}

export function winner(board: Board): Side | null {
  if (hasFive(board, 'black')) return 'black';
  if (hasFive(board, 'white')) return 'white';
  return null;
}

/** 局面是否能交给引擎：返回具体原因，不能分析时给出一句话。 */
export function positionProblem(board: Board): string | null {
  const { black, white } = stoneCounts(board);
  if (sideToMove(board) === null) return `棋子数不对（黑 ${black}、白 ${white}）`;
  if (winner(board) !== null) return '已经分出胜负';
  if (black + white >= CELLS) return '棋盘已满';
  return null;
}

/** 两个局面之间多出来的那一颗子（最后一手）；不是恰好多一颗返回 null。 */
export function addedStone(previous: Board | null, next: Board): Point | null {
  if (!previous) return null;
  let found: Point | null = null;
  for (let index = 0; index < CELLS; index += 1) {
    if (previous[index] === next[index]) continue;
    if (previous[index] !== null || next[index] === null || found) return null;
    found = pointOf(index);
  }
  return found;
}
