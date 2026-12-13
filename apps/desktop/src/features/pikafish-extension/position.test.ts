import { describe, expect, it } from 'vitest';

import {
  formatFen,
  initialBoard,
  moveToUci,
  parseFen,
  parseUci,
  squareIndex,
  squareName,
  startPosition,
} from './position';
import { START_FEN } from './types';

const START = START_FEN;

describe('FEN 编解码', () => {
  it('开局 FEN 往返不变', () => {
    expect(formatFen(parseFen(START))).toBe(START);
  });

  it('开局 90 格且四角是双车', () => {
    const position = parseFen(START);
    expect(position.board).toHaveLength(90);
    expect(position.board[0]).toEqual({ color: 'black', kind: 'r' });
    expect(position.board[8]).toEqual({ color: 'black', kind: 'r' });
    expect(position.board[81]).toEqual({ color: 'red', kind: 'r' });
    expect(position.board[89]).toEqual({ color: 'red', kind: 'r' });
    expect(position.board[85]).toEqual({ color: 'red', kind: 'k' });
    expect(position.side).toBe('red');
    expect(position.halfmove).toBe(0);
    expect(position.fullmove).toBe(1);
  });

  it('往返保留行棋方与回合计数', () => {
    const fen = 'rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR b - - 7 23';
    expect(formatFen(parseFen(fen))).toBe(fen);
  });

  it('允许缺王的局面（摆棋中途）', () => {
    const position = parseFen('3k5/9/9/9/9/9/9/9/9/9 w - - 0 1');
    expect(position.board.filter((piece) => piece?.kind === 'k')).toHaveLength(1);
  });

  it('拒绝非法 FEN', () => {
    const illegal = [
      'rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9 w - - 0 1',
      'rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABN w - - 0 1',
      'rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNRX w - - 0 1',
      'xnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w - - 0 1',
      '9/9/9/9/9/9/9/9/9/9 x - - 0 1',
      '9/9/9/9/9/9/9/9/9/9 w - - x 1',
      '9/9/9/9/9/9/9/9/9/9 w - - 0 0',
      '4K4/9/9/9/9/9/9/9/9/4K4 w - - 0 1',
    ];
    for (const fen of illegal) expect(() => parseFen(fen), fen).toThrow(Error);
  });
});

describe('格子编号与坐标', () => {
  it('四个角与中线的名字', () => {
    expect(squareName(0)).toBe('a9');
    expect(squareName(8)).toBe('i9');
    expect(squareName(81)).toBe('a0');
    expect(squareName(89)).toBe('i0');
    expect(squareName(85)).toBe('e0');
    expect(squareIndex('a0')).toBe(81);
    expect(squareIndex('e0')).toBe(85);
    expect(squareIndex('i9')).toBe(8);
  });

  it('90 格往返唯一', () => {
    const names = new Set<string>();
    for (let index = 0; index < 90; index += 1) {
      const name = squareName(index);
      expect(squareIndex(name)).toBe(index);
      names.add(name);
    }
    expect(names.size).toBe(90);
  });

  it('越界或坏名字抛错', () => {
    expect(() => squareName(90)).toThrow(Error);
    expect(() => squareIndex('j0')).toThrow(Error);
    expect(() => squareIndex('a10')).toThrow(Error);
  });

  it('UCI 着法往返', () => {
    expect(moveToUci({ from: 70, to: 67 })).toBe('h2e2');
    expect(parseUci('h2e2')).toEqual({ from: 70, to: 67 });
    expect(() => parseUci('h2e')).toThrow(Error);
    expect(() => parseUci('h2e10')).toThrow(Error);
    expect(() => parseUci('')).toThrow(Error);
  });
});

describe('初始局面', () => {
  it('每次返回独立副本', () => {
    const first = startPosition();
    const second = startPosition();
    expect(first).toEqual(second);
    expect(first.board).not.toBe(second.board);
  });

  it('initialBoard 是 90 格空棋盘', () => {
    const board = initialBoard();
    expect(board).toHaveLength(90);
    expect(board.every((piece) => piece === null)).toBe(true);
    expect(initialBoard()).not.toBe(board);
  });
});
