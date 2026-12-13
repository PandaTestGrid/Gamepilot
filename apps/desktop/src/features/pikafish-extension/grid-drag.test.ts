import { describe, expect, it } from 'vitest';
import { createGrid, dragGrid, hitGrid } from './grid-drag';

const start = { x0: 40, y0: 100, dx: 40, dy: 40, redOnTop: false };
// 右下角交叉点 = (40 + 8*40, 100 + 9*40) = (360, 460)

describe('dragGrid', () => {
  it('拖中间：整体平移，格距不变', () => {
    expect(dragGrid('move', start, { x: 100, y: 200 }, { x: 130, y: 180 })).toEqual({ ...start, x0: 70, y0: 80 });
  });

  it('拖右下角：左上固定，格距随之变', () => {
    const next = dragGrid('br', start, { x: 360, y: 460 }, { x: 440, y: 550 })!;
    expect(next).toMatchObject({ x0: 40, y0: 100 });
    expect(next.dx).toBeCloseTo(50);
    expect(next.dy).toBeCloseTo(50);
  });

  it('拖左上角：右下固定', () => {
    const next = dragGrid('tl', start, { x: 40, y: 100 }, { x: 80, y: 190 })!;
    expect(next.x0).toBe(80);
    expect(next.y0).toBe(190);
    expect(next.x0 + 8 * next.dx).toBeCloseTo(360);
    expect(next.y0 + 9 * next.dy).toBeCloseTo(460);
  });

  it('拖右上角与左下角：各自只动自己的那条边', () => {
    const tr = dragGrid('tr', start, { x: 360, y: 100 }, { x: 400, y: 160 })!;
    expect(tr.x0).toBe(40);
    expect(tr.x0 + 8 * tr.dx).toBeCloseTo(400);
    expect(tr.y0).toBe(160);
    expect(tr.y0 + 9 * tr.dy).toBeCloseTo(460);
    const bl = dragGrid('bl', start, { x: 40, y: 460 }, { x: 20, y: 500 })!;
    expect(bl.x0).toBe(20);
    expect(bl.x0 + 8 * bl.dx).toBeCloseTo(360);
    expect(bl.y0).toBe(100);
    expect(bl.y0 + 9 * bl.dy).toBeCloseTo(500);
  });

  it('缩得过小（交叉点挤到一起）就忽略这次拖动', () => {
    expect(dragGrid('br', start, { x: 360, y: 460 }, { x: 45, y: 105 })).toBeNull();
  });
});

describe('createGrid（在空白处拖出网格）', () => {
  it('矩形四角就是棋盘四个角的交叉点', () => {
    const grid = createGrid({ x: 40, y: 100 }, { x: 360, y: 460 }, false)!;
    expect(grid).toMatchObject({ x0: 40, y0: 100, dx: 40, dy: 40, redOnTop: false });
  });

  it('从哪个角开始拖都一样，左上角永远是 (x0, y0)', () => {
    const grid = createGrid({ x: 360, y: 460 }, { x: 40, y: 100 }, true)!;
    expect(grid).toMatchObject({ x0: 40, y0: 100, dx: 40, dy: 40, redOnTop: true });
    const mixed = createGrid({ x: 360, y: 100 }, { x: 40, y: 460 }, false)!;
    expect(mixed).toMatchObject({ x0: 40, y0: 100 });
  });

  it('拖到哪里就是哪里：横纵格距各算各的，不会被强行拉成正方形', () => {
    // 宽 320 → dx 40；高 380 → dy 42.2
    const grid = createGrid({ x: 40, y: 100 }, { x: 360, y: 480 }, false)!;
    expect(grid.dx).toBeCloseTo(40);
    expect(grid.dy).toBeCloseTo(380 / 9);
    const skewed = createGrid({ x: 40, y: 100 }, { x: 360, y: 640 }, false)!;
    expect(skewed.dx).toBeCloseTo(40);
    expect(skewed.dy).toBeCloseTo(60);
  });

  it('拖得太小（只是点了一下）不创建网格', () => {
    expect(createGrid({ x: 40, y: 100 }, { x: 44, y: 103 }, false)).toBeNull();
  });
});

describe('dragGrid 的 keepRatio（自动调整比例）', () => {
  const wide = { x0: 40, y0: 100, dx: 40, dy: 50, redOnTop: false };

  it('拖角时横纵格距按原比例一起缩放，对角固定', () => {
    const right = 40 + 8 * 40;
    const bottom = 100 + 9 * 50;
    const next = dragGrid('br', wide, { x: right, y: bottom }, { x: right + 80, y: bottom + 10 }, true)!;
    expect(next.dy / next.dx).toBeCloseTo(50 / 40);
    expect(next).toMatchObject({ x0: 40, y0: 100 });
    const tl = dragGrid('tl', wide, { x: 40, y: 100 }, { x: 80, y: 130 }, true)!;
    expect(tl.dy / tl.dx).toBeCloseTo(50 / 40);
    expect(tl.x0 + 8 * tl.dx).toBeCloseTo(right);
    expect(tl.y0 + 9 * tl.dy).toBeCloseTo(bottom);
  });

  it('不锁比例（按住 Shift）时可以自由拉伸', () => {
    const next = dragGrid('br', wide, { x: 360, y: 550 }, { x: 440, y: 560 })!;
    expect(next.dx).toBeCloseTo(50);
    expect(next.dy).toBeCloseTo((560 - 100) / 9);
  });
});

describe('hitGrid', () => {
  const grid = { x0: 40, y0: 100, dx: 40, dy: 40, redOnTop: false };

  it('四个角附近是缩放，网格里面是移动，外面是空白', () => {
    expect(hitGrid(grid, { x: 44, y: 104 }, 12)).toBe('tl');
    expect(hitGrid(grid, { x: 356, y: 104 }, 12)).toBe('tr');
    expect(hitGrid(grid, { x: 44, y: 456 }, 12)).toBe('bl');
    expect(hitGrid(grid, { x: 356, y: 456 }, 12)).toBe('br');
    expect(hitGrid(grid, { x: 200, y: 280 }, 12)).toBe('move');
    expect(hitGrid(grid, { x: 600, y: 700 }, 12)).toBeNull();
  });
});
