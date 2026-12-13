import { describe, expect, it } from 'vitest';

import { moveToChinese } from './notation';
import { parseFen, squareIndex, startPosition } from './position';
import { START_FEN, type Position } from './types';

function move(from: string, to: string): { from: number; to: number } {
  return { from: squareIndex(from), to: squareIndex(to) };
}

function blackToMove(): Position {
  return parseFen(START_FEN.replace(' w ', ' b '));
}

describe('开局典型着法（红方）', () => {
  const start = startPosition();

  it('炮二平五：右炮平中', () => {
    expect(moveToChinese(start, move('h2', 'e2'))).toBe('炮二平五');
  });

  it('炮八平五：左炮平中', () => {
    expect(moveToChinese(start, move('b2', 'e2'))).toBe('炮八平五');
  });

  it('马八进七：左马跳正马', () => {
    expect(moveToChinese(start, move('b0', 'c2'))).toBe('马八进七');
  });

  it('车一进一：右车提一步', () => {
    expect(moveToChinese(start, move('i0', 'i1'))).toBe('车一进一');
  });

  it('仕四进五、相七进五：士相记落点纵线', () => {
    expect(moveToChinese(start, move('f0', 'e1'))).toBe('仕四进五');
    expect(moveToChinese(start, move('c0', 'e2'))).toBe('相七进五');
  });

  it('兵五进一、帅五进一：兵力用步数', () => {
    expect(moveToChinese(start, move('e3', 'e4'))).toBe('兵五进一');
    expect(moveToChinese(start, move('e0', 'e1'))).toBe('帅五进一');
  });
});

describe('开局典型着法（黑方）', () => {
  const black = blackToMove();

  it('炮8平5：黑右炮平中', () => {
    expect(moveToChinese(black, move('h7', 'e7'))).toBe('炮8平5');
  });

  it('马2进3：黑左马跳正马', () => {
    expect(moveToChinese(black, move('b9', 'c7'))).toBe('马2进3');
  });

  it('卒1进1、士6进5：黑方纵线从左往右数', () => {
    expect(moveToChinese(black, move('a6', 'a5'))).toBe('卒1进1');
    expect(moveToChinese(black, move('f9', 'e8'))).toBe('士6进5');
    expect(moveToChinese(black, move('c9', 'e7'))).toBe('象3进5');
  });
});

describe('同一纵线上的同种子', () => {
  // 红方双车同在 a 线：a1 靠上为「前」，a0 为「后」。
  const position = parseFen('3k5/9/9/9/9/9/9/9/R8/R3K4 w - - 0 1');

  it('前车 / 后车代替起点纵线', () => {
    expect(moveToChinese(position, move('a1', 'a2'))).toBe('前车进一');
    expect(moveToChinese(position, move('a0', 'b0'))).toBe('后车平八');
  });

  it('三子同线用前 / 中 / 后', () => {
    const pawns = parseFen('3k5/9/4P4/4P4/4P4/9/9/9/9/4K4 w - - 0 1');
    expect(moveToChinese(pawns, move('e7', 'e8'))).toBe('前兵进一');
    expect(moveToChinese(pawns, move('e6', 'd6'))).toBe('中兵平六');
    expect(moveToChinese(pawns, move('e5', 'd5'))).toBe('后兵平六');
  });
});

describe('非法着法', () => {
  const start = startPosition();

  it('走不动的着法抛错', () => {
    expect(() => moveToChinese(start, move('a0', 'i0'))).toThrow(Error);
    expect(() => moveToChinese(start, move('e4', 'e5'))).toThrow(Error);
  });

  it('轮到对方时抛错', () => {
    expect(() => moveToChinese(start, move('a9', 'a8'))).toThrow(Error);
  });
});
