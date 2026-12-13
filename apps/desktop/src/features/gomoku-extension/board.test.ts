import { describe, expect, it } from 'vitest';
import {
  CELLS,
  SIZE,
  addedStone,
  boardFromRows,
  emptyBoard,
  hasFive,
  indexOf,
  notation,
  opposite,
  pointOf,
  positionProblem,
  rowsFromBoard,
  samePlacement,
  sideToMove,
  stoneCounts,
  winner,
  type Cell,
} from './board';

function place(...stones: [number, number, 'black' | 'white'][]): Cell[] {
  const board = emptyBoard();
  for (const [x, y, side] of stones) board[indexOf({ x, y })] = side;
  return board;
}

describe('五子棋棋盘', () => {
  it('15×15，下标和坐标互逆，记号是列字母 + 行号（自上而下）', () => {
    expect(CELLS).toBe(SIZE * SIZE);
    expect(pointOf(indexOf({ x: 3, y: 11 }))).toEqual({ x: 3, y: 11 });
    expect(notation({ x: 7, y: 7 })).toBe('H8');
    expect(notation({ x: 0, y: 0 })).toBe('A1');
    expect(notation({ x: 14, y: 14 })).toBe('O15');
    expect(opposite('black')).toBe('white');
  });

  it('引擎的 15 行字符串和棋盘互相转换', () => {
    const rows = Array.from({ length: SIZE }, () => '.'.repeat(SIZE));
    rows[7] = '.......xo......';
    const board = boardFromRows(rows);
    expect(board[indexOf({ x: 7, y: 7 })]).toBe('black');
    expect(board[indexOf({ x: 8, y: 7 })]).toBe('white');
    expect(rowsFromBoard(board)).toEqual(rows);
    expect(() => boardFromRows(rows.slice(1))).toThrow();
    expect(() => boardFromRows(rows.map((row) => row.slice(1)))).toThrow();
  });

  it('黑先：子数相等轮黑，黑多一子轮白，其它不可能', () => {
    expect(sideToMove(emptyBoard())).toBe('black');
    expect(sideToMove(place([7, 7, 'black']))).toBe('white');
    expect(sideToMove(place([7, 7, 'black'], [8, 8, 'white']))).toBe('black');
    expect(sideToMove(place([7, 7, 'white']))).toBeNull();
    expect(sideToMove(place([1, 1, 'black'], [2, 2, 'black'], [3, 3, 'black']))).toBeNull();
    expect(stoneCounts(place([1, 1, 'black'], [2, 2, 'white'], [3, 3, 'white']))).toEqual({ black: 1, white: 2 });
  });

  it('横、竖、两个斜向的五连都算赢；四连不算；自由规则下长连也算', () => {
    const line = (dx: number, dy: number, length: number) =>
      place(...Array.from({ length }, (_, step): [number, number, 'black'] => [3 + dx * step, 3 + dy * step, 'black']));
    for (const [dx, dy] of [
      [1, 0],
      [0, 1],
      [1, 1],
    ] as const) {
      expect(hasFive(line(dx, dy, 5), 'black')).toBe(true);
      expect(hasFive(line(dx, dy, 4), 'black')).toBe(false);
    }
    const anti = place(...Array.from({ length: 5 }, (_, step): [number, number, 'white'] => [10 - step, 3 + step, 'white']));
    expect(hasFive(anti, 'white')).toBe(true);
    expect(hasFive(anti, 'black')).toBe(false);
    expect(winner(line(1, 0, 6))).toBe('black');
    expect(winner(emptyBoard())).toBeNull();
  });

  it('不能分析的局面给出原因：棋子数不对、已分出胜负、棋盘已满', () => {
    expect(positionProblem(emptyBoard())).toBeNull();
    expect(positionProblem(place([7, 7, 'white']))).toBe('棋子数不对（黑 0、白 1）');
    const won = place(
      ...Array.from({ length: 5 }, (_, step): [number, number, 'black'] => [3 + step, 3, 'black']),
      ...Array.from({ length: 4 }, (_, step): [number, number, 'white'] => [3 + step, 5, 'white']),
    );
    expect(positionProblem(won)).toBe('已经分出胜负');
  });

  it('两次识别之间恰好多一颗子才算「最后一手」', () => {
    const before = place([7, 7, 'black']);
    const after = place([7, 7, 'black'], [8, 8, 'white']);
    expect(addedStone(before, after)).toEqual({ x: 8, y: 8 });
    expect(addedStone(null, after)).toBeNull();
    expect(addedStone(before, place([7, 7, 'black'], [8, 8, 'white'], [9, 9, 'black']))).toBeNull();
    expect(addedStone(after, before)).toBeNull();
    expect(samePlacement(before, place([7, 7, 'black']))).toBe(true);
    expect(samePlacement(before, after)).toBe(false);
  });
});
