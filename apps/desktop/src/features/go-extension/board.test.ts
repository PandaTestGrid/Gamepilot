import { describe, expect, it } from 'vitest';
import {
  arrivedStone,
  boardFromRows,
  emptyBoard,
  guessTurn,
  indexOf,
  inferTurn,
  moveNotation,
  notation,
  opposite,
  pointOf,
  positionKey,
  positionProblem,
  rowsFromBoard,
  samePlacement,
  sizeOf,
  starPoints,
  stoneCounts,
  type Cell,
  type Side,
} from './board';

function place(size: number, ...stones: [number, number, Side][]): Cell[] {
  const board = emptyBoard(size);
  for (const [x, y, side] of stones) board[indexOf({ x, y }, size)] = side;
  return board;
}

describe('围棋棋盘', () => {
  it('路数就是 √格数，下标和坐标互逆', () => {
    for (const size of [9, 13, 19]) {
      const board = emptyBoard(size);
      expect(sizeOf(board)).toBe(size);
      expect(pointOf(indexOf({ x: 3, y: size - 1 }, size), size)).toEqual({ x: 3, y: size - 1 });
    }
    expect(opposite('black')).toBe('white');
  });

  it('记号是 GTP 风格：列字母跳过 I，行号自下而上', () => {
    expect(notation({ x: 3, y: 15 }, 19)).toBe('D4');
    expect(notation({ x: 15, y: 3 }, 19)).toBe('Q16');
    expect(notation({ x: 0, y: 0 }, 19)).toBe('A19');
    expect(notation({ x: 8, y: 0 }, 19)).toBe('J19');
    expect(notation({ x: 18, y: 18 }, 19)).toBe('T1');
    expect(notation({ x: 4, y: 4 }, 9)).toBe('E5');
    expect(notation({ x: 6, y: 6 }, 13)).toBe('G7');
    expect(moveNotation('pass', 19)).toBe('虚着');
    expect(moveNotation({ x: 3, y: 15 }, 19)).toBe('D4');
  });

  it('行字符串和棋盘互相转换；路数只能是 9/13/19 的正方形', () => {
    const rows = Array.from({ length: 9 }, () => '.'.repeat(9));
    rows[4] = '....xo...';
    const board = boardFromRows(rows);
    expect(board[indexOf({ x: 4, y: 4 }, 9)]).toBe('black');
    expect(board[indexOf({ x: 5, y: 4 }, 9)]).toBe('white');
    expect(rowsFromBoard(board)).toEqual(rows);
    expect(() => boardFromRows(rows.slice(1))).toThrow();
    expect(() => boardFromRows(rows.map((row) => row.slice(1)))).toThrow();
    expect(() => boardFromRows(Array.from({ length: 15 }, () => '.'.repeat(15)))).toThrow();
  });

  it('星位：19 路 9 个，13 路和 9 路各 5 个，都在棋盘里', () => {
    expect(starPoints(19)).toHaveLength(9);
    expect(starPoints(13)).toHaveLength(5);
    expect(starPoints(9)).toHaveLength(5);
    expect(starPoints(19)).toContainEqual({ x: 9, y: 9 });
    expect(starPoints(19)).toContainEqual({ x: 3, y: 15 });
    expect(starPoints(9)).toContainEqual({ x: 2, y: 6 });
    expect(starPoints(13)).toContainEqual({ x: 6, y: 6 });
    for (const size of [9, 13, 19]) {
      for (const point of starPoints(size)) {
        expect(point.x).toBeGreaterThanOrEqual(0);
        expect(point.x).toBeLessThan(size);
      }
    }
  });

  it('局面标识带轮到谁和棋盘；不同路数不会撞', () => {
    expect(positionKey(emptyBoard(9), 'black')).not.toBe(positionKey(emptyBoard(13), 'black'));
    expect(positionKey(emptyBoard(9), 'black')).not.toBe(positionKey(emptyBoard(9), 'white'));
    expect(positionKey(place(9, [1, 1, 'black']), 'white')).toBe(positionKey(place(9, [1, 1, 'black']), 'white'));
    expect(positionProblem(emptyBoard(19))).toBeNull();
    expect(positionProblem(emptyBoard(15))).toBe('棋盘路数不对');
    expect(stoneCounts(place(9, [1, 1, 'black'], [2, 2, 'white'], [3, 3, 'white']))).toEqual({ black: 1, white: 2 });
    expect(samePlacement(place(9, [1, 1, 'black']), place(9, [1, 1, 'black']))).toBe(true);
    expect(samePlacement(place(9), place(13))).toBe(false);
  });

  it('新落的子：恰好一颗才算；轮到谁 = 新子的对手；看不出来沿用原来的', () => {
    const before = place(19, [3, 3, 'black']);
    const after = place(19, [3, 3, 'black'], [15, 15, 'white']);
    expect(arrivedStone(before, after)).toEqual({ point: { x: 15, y: 15 }, side: 'white' });
    expect(arrivedStone(null, after)).toBeNull();
    expect(arrivedStone(before, before)).toBeNull();
    expect(arrivedStone(before, place(19, [3, 3, 'black'], [15, 15, 'white'], [9, 9, 'black']))).toBeNull();
    expect(arrivedStone(place(9), place(13))).toBeNull();
    expect(inferTurn(before, after, 'white')).toBe('black');
    expect(inferTurn(after, place(19, [3, 3, 'black'], [15, 15, 'white'], [9, 9, 'black']), 'white')).toBe('white');
    expect(inferTurn(null, after, 'white')).toBe('white');
  });

  it('提子：对方落子同时少了子，仍然按新落的那颗子推断', () => {
    const before = place(9, [1, 1, 'white'], [0, 1, 'black'], [1, 0, 'black'], [2, 1, 'black']);
    // 黑在 (1,2) 提掉白子 (1,1)。
    const after = place(9, [0, 1, 'black'], [1, 0, 'black'], [2, 1, 'black'], [1, 2, 'black']);
    expect(arrivedStone(before, after)).toEqual({ point: { x: 1, y: 2 }, side: 'black' });
    expect(inferTurn(before, after, 'black')).toBe('white');
  });

  it('第一次看到的局面：空盘黑先，黑子比白子多就估轮白，其余估轮黑', () => {
    expect(guessTurn(emptyBoard(19))).toBe('black');
    expect(guessTurn(place(19, [3, 3, 'black']))).toBe('white');
    expect(guessTurn(place(19, [3, 3, 'black'], [15, 15, 'white']))).toBe('black');
    expect(guessTurn(place(19, [3, 3, 'white']))).toBe('black');
  });
});
