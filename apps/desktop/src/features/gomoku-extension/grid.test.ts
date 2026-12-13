import { describe, expect, it } from 'vitest';
import { createGrid, dragGrid, hitGrid } from './grid-drag';
import { gridAbnormal, parseCalibration, pointAt, pointCenter } from './grid';

const start = { x0: 40, y0: 100, dx: 30, dy: 30 };
// 右下角交叉点 = (40 + 14*30, 100 + 14*30) = (460, 520)

describe('网格几何', () => {
  it('交叉点中心、点击落在哪个交叉点、存档校验、比例异常', () => {
    expect(pointCenter(start, { x: 7, y: 7 })).toEqual({ x: 250, y: 310 });
    expect(pointAt(start, { x: 252, y: 308 })).toEqual({ x: 7, y: 7 });
    expect(pointAt(start, { x: 5, y: 5 })).toBeNull();
    expect(parseCalibration({ x0: 1, y0: 2, dx: 30, dy: 31 })).toEqual({ x0: 1, y0: 2, dx: 30, dy: 31 });
    expect(parseCalibration({ x0: 1, y0: 2, dx: 2, dy: 31 })).toBeNull();
    expect(parseCalibration({ x0: 'a', y0: 2, dx: 30, dy: 31 })).toBeNull();
    expect(gridAbnormal({ dx: 30, dy: 30 })).toBe(false);
    expect(gridAbnormal({ dx: 30, dy: 20 })).toBe(true);
    expect(gridAbnormal(null)).toBe(false);
  });
});

describe('createGrid（在空白处拖出网格）', () => {
  it('矩形四角就是棋盘四个角；从哪个角拖都一样', () => {
    expect(createGrid({ x: 40, y: 100 }, { x: 460, y: 520 })).toEqual({ x0: 40, y0: 100, dx: 30, dy: 30 });
    expect(createGrid({ x: 460, y: 520 }, { x: 40, y: 100 })).toEqual({ x0: 40, y0: 100, dx: 30, dy: 30 });
    expect(createGrid({ x: 460, y: 100 }, { x: 40, y: 520 })).toMatchObject({ x0: 40, y0: 100 });
  });

  it('拖到哪里就是哪里：横纵格距各算各的，不会被强行拉成正方形；太小返回 null', () => {
    const near = createGrid({ x: 40, y: 100 }, { x: 460, y: 556 })!;
    expect(near.dx).toBeCloseTo(30);
    expect(near.dy).toBeCloseTo(32.571, 2);
    const skewed = createGrid({ x: 40, y: 100 }, { x: 460, y: 940 })!;
    expect(skewed.dx).toBeCloseTo(30);
    expect(skewed.dy).toBeCloseTo(60);
    expect(createGrid({ x: 40, y: 100 }, { x: 44, y: 103 })).toBeNull();
  });
});

describe('dragGrid / hitGrid', () => {
  it('拖中间整体平移，格距不变', () => {
    expect(dragGrid('move', start, { x: 100, y: 200 }, { x: 130, y: 180 })).toEqual({ ...start, x0: 70, y0: 80 });
  });

  it('拖角：对角固定；keepRatio 时横纵格距按原比例一起缩放', () => {
    const free = dragGrid('br', start, { x: 460, y: 520 }, { x: 600, y: 700 })!;
    expect(free).toMatchObject({ x0: 40, y0: 100 });
    expect(free.dx).toBeCloseTo(40);
    expect(free.dy).toBeCloseTo((700 - 100) / 14);
    const wide = { x0: 40, y0: 100, dx: 30, dy: 36 };
    const locked = dragGrid('br', wide, { x: 460, y: 604 }, { x: 600, y: 640 }, true)!;
    expect(locked.dy / locked.dx).toBeCloseTo(36 / 30);
    const tl = dragGrid('tl', start, { x: 40, y: 100 }, { x: 80, y: 160 }, true)!;
    expect(tl.x0 + 14 * tl.dx).toBeCloseTo(460);
    expect(tl.y0 + 14 * tl.dy).toBeCloseTo(520);
    expect(dragGrid('br', start, { x: 460, y: 520 }, { x: 45, y: 105 })).toBeNull();
  });

  it('四个角附近缩放，网格里面移动，外面是空白', () => {
    expect(hitGrid(start, { x: 44, y: 104 }, 12)).toBe('tl');
    expect(hitGrid(start, { x: 456, y: 104 }, 12)).toBe('tr');
    expect(hitGrid(start, { x: 44, y: 516 }, 12)).toBe('bl');
    expect(hitGrid(start, { x: 456, y: 516 }, 12)).toBe('br');
    expect(hitGrid(start, { x: 250, y: 310 }, 12)).toBe('move');
    expect(hitGrid(start, { x: 900, y: 900 }, 12)).toBeNull();
  });
});
