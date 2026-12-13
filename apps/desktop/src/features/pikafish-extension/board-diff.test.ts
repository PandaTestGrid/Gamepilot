import { describe, expect, it } from 'vitest';
import { inferSideToMove, pieceCode, samePlacement } from './board-diff';
import { applyMove } from './moves';
import { parseUci, startPosition } from './position';

describe('识别结果比较', () => {
  it('根据前后两次识别推断轮到谁走', () => {
    const opening = startPosition();
    const afterRed = applyMove(opening, parseUci('h2e2'));
    expect(inferSideToMove(null, opening.board, 'red')).toBe('red');
    expect(inferSideToMove(opening.board, afterRed.board, 'red')).toBe('black');
    const afterBlack = applyMove(afterRed, parseUci('h9g7'));
    expect(inferSideToMove(afterRed.board, afterBlack.board, 'red')).toBe('red');
    expect(inferSideToMove(opening.board, opening.board, 'black')).toBe('black');
  });

  it('一次识别里多处变化（动画中途）推断不出，沿用原来的行棋方', () => {
    const opening = startPosition();
    const broken = opening.board.slice();
    broken[0] = null;
    broken[8] = null;
    expect(inferSideToMove(opening.board, broken, 'red')).toBe('red');
  });

  it('samePlacement 按棋子（颜色 + 种类）逐格比较', () => {
    const opening = startPosition();
    expect(samePlacement(opening.board, startPosition().board)).toBe(true);
    expect(samePlacement(opening.board, applyMove(opening, parseUci('h2e2')).board)).toBe(false);
    expect(samePlacement(opening.board, opening.board.slice(1))).toBe(false);
    expect(pieceCode({ color: 'red', kind: 'r' })).toBe('R');
    expect(pieceCode({ color: 'black', kind: 'r' })).toBe('r');
  });
});
