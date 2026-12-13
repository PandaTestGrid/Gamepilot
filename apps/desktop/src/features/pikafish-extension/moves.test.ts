import { describe, expect, it } from 'vitest';

import {
  allLegalMoves,
  applyMove,
  isKingInCheck,
  isLegal,
  kingsPresent,
  legalMoves,
} from './moves';
import { parseFen, squareIndex, squareName, startPosition } from './position';
import type { Position } from './types';

/** 某格的合法目标，写成 UCI 名字好对照棋谱。 */
function targets(position: Position, square: string): string[] {
  return legalMoves(position, squareIndex(square))
    .map((move) => squareName(move.to))
    .sort();
}

function positionOf(fen: string): Position {
  return parseFen(fen);
}

describe('车', () => {
  it('开局被己方马挡住，只能沿己方纵线走到兵前', () => {
    const start = startPosition();
    expect(targets(start, 'a0')).toEqual(['a1', 'a2']);
    expect(targets(start, 'i0')).toEqual(['i1', 'i2']);
  });

  it('可以吃敌方棋子，吃完即止', () => {
    // 红车 a0 沿 a 线走到 a3 吃黑车；横线被己方 b0 马堵死。
    const position = positionOf('3k5/9/9/9/9/9/r8/1C5C1/9/RNBAKABNR w - - 0 1');
    expect(targets(position, 'a0')).toEqual(['a1', 'a2', 'a3']);
  });
});

describe('炮', () => {
  it('开局横纵线都能走空格，隔着炮架可以吃子', () => {
    // b2 炮：向上 b3–b6 四个空点，b7 黑炮当架、吃 b9 黑马；向下 b1；
    // 横向 a2 与 c2–g2（h2 己方炮当架）。
    const moves = targets(startPosition(), 'b2');
    expect(moves).toEqual([
      'a2',
      'b1',
      'b3',
      'b4',
      'b5',
      'b6',
      'b9',
      'c2',
      'd2',
      'e2',
      'f2',
      'g2',
    ]);
    expect(moves).not.toContain('b7');
    expect(moves).not.toContain('b8');
  });

  it('吃子必须隔一个炮架', () => {
    // 红炮 a0、己方兵 a3 当架、黑车 a5 可吃；a4 是架后的空格，不能落脚。
    // 横向 b0–d0 是空格滑动，e0 己方帅当架。
    const position = positionOf('3k5/9/9/9/r8/9/P8/9/9/C3K4 w - - 0 1');
    const moves = targets(position, 'a0');
    expect(moves).toContain('a5');
    expect(moves).not.toContain('a3');
    expect(moves).not.toContain('a4');
    expect(moves).toEqual(['a1', 'a2', 'a5', 'b0', 'c0', 'd0']);
  });
});

describe('马', () => {
  it('开局马腿没被蹩就有两个落点', () => {
    const start = startPosition();
    expect(targets(start, 'b0')).toEqual(['a2', 'c2']);
    expect(targets(start, 'h0')).toEqual(['g2', 'i2']);
  });

  it('蹩马腿的两路都走不了', () => {
    // 红马 e4：黑卒 e5 蹩住 d6/f6，黑卒 f4 蹩住 g3/g5，只剩四条腿可走。
    const position = positionOf('3k5/9/9/9/4p4/4Np3/9/9/9/4K4 w - - 0 1');
    expect(targets(position, 'e4')).toEqual(['c3', 'c5', 'd2', 'f2']);
  });
});

describe('相 / 象', () => {
  it('开局相眼全空，两个落点都在己方半场', () => {
    const start = startPosition();
    expect(targets(start, 'c0')).toEqual(['a2', 'e2']);
    expect(targets(start, 'g0')).toEqual(['e2', 'i2']);
  });

  it('塞象眼走不了，且不能过河', () => {
    // c4 相：a2 的象眼 b3 被己方兵塞住；e6/a6 过河不可走。
    expect(targets(positionOf('3k5/9/9/9/9/2B6/9/9/9/4K4 w - - 0 1'), 'c4')).toEqual([
      'a2',
      'e2',
    ]);
    expect(targets(positionOf('3k5/9/9/9/9/2B6/1P7/9/9/4K4 w - - 0 1'), 'c4')).toEqual(['e2']);
  });
});

describe('仕 / 帅', () => {
  it('仕只能在九宫里斜走一步', () => {
    const start = startPosition();
    expect(targets(start, 'd0')).toEqual(['e1']);
    expect(targets(start, 'f0')).toEqual(['e1']);
  });

  it('帅只能在九宫里直走一步', () => {
    expect(targets(startPosition(), 'e0')).toEqual(['e1']);
    expect(targets(positionOf('k8/9/9/9/9/9/9/9/3K5/9 w - - 0 1'), 'd1')).toEqual([
      'd0',
      'd2',
      'e1',
    ]);
  });
});

describe('兵 / 卒', () => {
  it('过河前只能向前一步', () => {
    expect(targets(startPosition(), 'a3')).toEqual(['a4']);
    expect(targets(positionOf('k8/9/9/3p5/9/9/9/9/9/4K4 b - - 0 1'), 'd6')).toEqual(['d5']);
  });

  it('过河后可以横走，不能退', () => {
    expect(targets(positionOf('k8/9/9/9/4P4/9/9/9/9/4K4 w - - 0 1'), 'e5')).toEqual([
      'd5',
      'e6',
      'f5',
    ]);
    expect(targets(positionOf('k8/9/9/9/9/3p5/9/9/9/4K4 b - - 0 1'), 'd4')).toEqual([
      'c4',
      'd3',
      'e4',
    ]);
  });
});

describe('将帅照面与自将过滤', () => {
  it('将帅在同一纵线且中间无子算被将军', () => {
    const facing = positionOf('4k4/9/9/9/9/9/9/9/9/4K4 w - - 0 1');
    expect(isKingInCheck(facing, 'red')).toBe(true);
    expect(isKingInCheck(facing, 'black')).toBe(true);
    const blocked = positionOf('4k4/9/9/9/4P4/9/9/9/9/4K4 w - - 0 1');
    expect(isKingInCheck(blocked, 'red')).toBe(false);
    expect(isKingInCheck(blocked, 'black')).toBe(false);
  });

  it('走子后不能把帅暴露给对方', () => {
    // 红兵 e6 是两帅之间唯一的子：平到 d6/f6 会照面，只能进一。
    const position = positionOf('4k4/9/9/4P4/9/9/9/9/9/4K4 w - - 0 1');
    expect(targets(position, 'e6')).toEqual(['e7']);
  });

  it('被将军时只能应着，且帅不能走到照面的纵线', () => {
    const position = positionOf('3kr4/9/9/9/9/9/9/9/R8/4K4 w - - 0 1');
    expect(isKingInCheck(position, 'red')).toBe(true);
    // 车只能垫到 e1 挡黑车。
    expect(targets(position, 'a1')).toEqual(['e1']);
    // 帅走 f0 可以；d0 会与 d9 黑将照面，e1 仍在黑车线上。
    expect(targets(position, 'e0')).toEqual(['f0']);
  });

  it('缺帅时不算被将军', () => {
    expect(isKingInCheck(positionOf('3k5/9/9/9/9/9/9/9/9/9 w - - 0 1'), 'red')).toBe(false);
  });
});

describe('合法性汇总与落子', () => {
  it('开局红方共 44 步', () => {
    const start = startPosition();
    const moves = allLegalMoves(start);
    expect(moves).toHaveLength(44);
    expect(moves.every((move) => start.board[move.from]?.color === 'red')).toBe(true);
  });

  it('isLegal 只认行棋方的合法着法', () => {
    const start = startPosition();
    expect(isLegal(start, { from: squareIndex('h2'), to: squareIndex('e2') })).toBe(true);
    expect(isLegal(start, { from: squareIndex('a0'), to: squareIndex('i0') })).toBe(false);
    expect(isLegal(start, { from: squareIndex('a9'), to: squareIndex('a8') })).toBe(false);
    expect(isLegal(start, { from: -1, to: 0 })).toBe(false);
    expect(isLegal(start, { from: 90, to: 0 })).toBe(false);
  });

  it('applyMove 换边、更新计数且不改原局面', () => {
    const start = startPosition();
    const after = applyMove(start, { from: squareIndex('h2'), to: squareIndex('e2') });
    expect(after.board[squareIndex('e2')]).toEqual({ color: 'red', kind: 'c' });
    expect(after.board[squareIndex('h2')]).toBeNull();
    expect(after.side).toBe('black');
    expect(after.halfmove).toBe(1);
    expect(after.fullmove).toBe(1);
    expect(start.board[squareIndex('h2')]).toEqual({ color: 'red', kind: 'c' });
    expect(start.side).toBe('red');

    const black = applyMove(after, { from: squareIndex('h9'), to: squareIndex('g7') });
    expect(black.side).toBe('red');
    expect(black.fullmove).toBe(2);
  });

  it('吃子重置半回合计数', () => {
    const position = positionOf('3k5/9/9/9/9/9/9/r8/9/R3K4 w - - 4 9');
    const after = applyMove(position, { from: squareIndex('a0'), to: squareIndex('a2') });
    expect(after.board[squareIndex('a2')]).toEqual({ color: 'red', kind: 'r' });
    expect(after.halfmove).toBe(0);
  });

  it('applyMove 拒绝非法着法', () => {
    const start = startPosition();
    expect(() => applyMove(start, { from: squareIndex('a0'), to: squareIndex('i0') })).toThrow(Error);
    expect(() => applyMove(start, { from: squareIndex('a9'), to: squareIndex('a8') })).toThrow(Error);
    expect(() => applyMove(start, { from: squareIndex('h2'), to: squareIndex('h2') })).toThrow(Error);
    expect(() => applyMove(start, { from: 200, to: 0 })).toThrow(Error);
  });

  it('kingsPresent 认缺王局面', () => {
    expect(kingsPresent(startPosition())).toBe(true);
    expect(kingsPresent(positionOf('3k5/9/9/9/9/9/9/9/9/9 w - - 0 1'))).toBe(false);
    expect(kingsPresent(positionOf('9/9/9/9/9/9/9/9/9/9 w - - 0 1'))).toBe(false);
  });
});
