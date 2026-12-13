import { describe, expect, it } from 'vitest';
import { positionProblem } from './position-check';
import { applyMove } from './moves';
import { parseFen, parseUci, startPosition } from './position';

const problem = (fen: string): string | null => positionProblem(parseFen(fen));

describe('局面合法性检查（防止引擎崩溃）', () => {
  it('开局与走子后的局面合法', () => {
    expect(positionProblem(startPosition())).toBeNull();
    expect(positionProblem(applyMove(startPosition(), parseUci('h2e2')))).toBeNull();
  });

  it('缺将帅、将帅照面、非行棋方被将军都不合法', () => {
    expect(problem('9/9/9/9/9/9/9/9/9/4K4 w - - 0 1')).toBe('缺少将帅');
    expect(problem('4k4/9/9/9/9/9/9/9/9/4K4 w - - 0 1')).toContain('将军');
    // 红车在 d 线上将住黑将：轮到黑方走是合法的，轮到红方走说明黑方走完还被将军，不合法。
    expect(problem('3k5/9/9/9/9/9/9/9/3R5/4K4 b - - 0 1')).toBeNull();
    expect(problem('3k5/9/9/9/9/9/9/9/3R5/4K4 w - - 0 1')).toContain('将军');
  });

  it('棋子数量超限与位置不合法', () => {
    expect(problem('rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w - - 0 1')).toBeNull();
    expect(problem('3k5/9/9/9/9/9/9/9/9/RRR1K4 w - - 0 1')).toBe('棋子数量超出规则');
    expect(problem('3k5/9/9/9/9/9/9/9/9/A3K4 w - - 0 1')).toBe('仕士位置不合法');
    expect(problem('3k5/9/9/9/9/9/9/9/9/4KA3 w - - 0 1')).toBeNull();
    expect(problem('3k5/9/9/9/9/9/9/9/9/2B1K4 w - - 0 1')).toBeNull();
    expect(problem('3k5/9/9/9/9/9/9/9/9/1B2K4 w - - 0 1')).toBe('相象位置不合法');
    expect(problem('3k5/9/9/9/9/9/9/9/9/P3K4 w - - 0 1')).toBe('兵卒位置不合法');
    expect(problem('3k5/9/9/9/9/9/9/9/9/K8 w - - 0 1')).toBe('将帅不在九宫内');
    expect(problem('3k5/9/9/9/4p4/9/9/9/9/4K4 w - - 0 1')).toBeNull();
    expect(problem('3k5/9/9/9/3p5/9/9/9/9/4K4 w - - 0 1')).toBe('兵卒位置不合法');
  });
});
