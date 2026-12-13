import { describe, expect, it } from 'vitest';
import { createGrid, dragGrid, hitGrid } from './grid-drag';
import { defaultGrid, gridAbnormal, parseCalibration, pointCenter, spans } from './grid';

describe('网格几何', () => {
  it('间隔数 = 路数 - 1；默认网格按路数取格距；交叉点中心；存档校验；比例异常', () => {
    expect(spans(19)).toBe(18);
    expect(spans(9)).toBe(8);
    const nine = defaultGrid(9);
    const nineteen = defaultGrid(19);
    expect(nine.x0 + 8 * nine.dx).toBeCloseTo(nineteen.x0 + 18 * nineteen.dx);
    expect(pointCenter({ x0: 40, y0: 100, dx: 30, dy: 30 }, { x: 7, y: 7 })).toEqual({ x: 250, y: 310 });
    expect(parseCalibration({ x0: 1, y0: 2, dx: 30, dy: 31 })).toEqual({ x0: 1, y0: 2, dx: 30, dy: 31 });
    expect(parseCalibration({ x0: 1, y0: 2, dx: 2, dy: 31 })).toBeNull();
    expect(gridAbnormal({ dx: 30, dy: 30 })).toBe(false);
    expect(gridAbnormal({ dx: 30, dy: 20 })).toBe(true);
    expect(gridAbnormal(null)).toBe(false);
  });
});

describe('拖动网格（按路数）', () => {
  it('在空白处拖出矩形：矩形四角就是棋盘四个角，格距按路数算', () => {
    expect(createGrid({ x: 40, y: 100 }, { x: 580, y: 640 }, 19)).toEqual({ x0: 40, y0: 100, dx: 30, dy: 30 });
    expect(createGrid({ x: 40, y: 100 }, { x: 280, y: 340 }, 9)).toEqual({ x0: 40, y0: 100, dx: 30, dy: 30 });
    expect(createGrid({ x: 580, y: 640 }, { x: 40, y: 100 }, 19)).toEqual({ x0: 40, y0: 100, dx: 30, dy: 30 });
    expect(createGrid({ x: 40, y: 100 }, { x: 44, y: 103 }, 19)).toBeNull();
    const skewed = createGrid({ x: 40, y: 100 }, { x: 580, y: 1000 }, 19)!;
    expect(skewed.dy).toBeCloseTo(50);
  });

  it('拖中间整体平移；拖角对角固定，keepRatio 时按原比例缩放', () => {
    const start = { x0: 40, y0: 100, dx: 30, dy: 30 };
    expect(dragGrid('move', start, { x: 100, y: 200 }, { x: 130, y: 180 }, 19)).toEqual({ ...start, x0: 70, y0: 80 });
    const free = dragGrid('br', start, { x: 580, y: 640 }, { x: 760, y: 820 }, 19)!;
    expect(free.dx).toBeCloseTo((760 - 40) / 18);
    expect(free.dy).toBeCloseTo((820 - 100) / 18);
    const wide = { x0: 40, y0: 100, dx: 30, dy: 36 };
    const locked = dragGrid('br', wide, { x: 580, y: 748 }, { x: 760, y: 800 }, 19, true)!;
    expect(locked.dy / locked.dx).toBeCloseTo(36 / 30);
    const tl = dragGrid('tl', start, { x: 40, y: 100 }, { x: 80, y: 160 }, 19, true)!;
    expect(tl.x0 + 18 * tl.dx).toBeCloseTo(580);
    expect(tl.y0 + 18 * tl.dy).toBeCloseTo(640);
    expect(dragGrid('br', start, { x: 580, y: 640 }, { x: 45, y: 105 }, 19)).toBeNull();
  });

  it('四个角附近缩放，网格里面移动，外面是空白；不同路数的边界不同', () => {
    const grid = { x0: 40, y0: 100, dx: 30, dy: 30 };
    expect(hitGrid(grid, { x: 44, y: 104 }, 12, 19)).toBe('tl');
    expect(hitGrid(grid, { x: 576, y: 636 }, 12, 19)).toBe('br');
    expect(hitGrid(grid, { x: 300, y: 300 }, 12, 19)).toBe('move');
    expect(hitGrid(grid, { x: 900, y: 900 }, 12, 19)).toBeNull();
    // 9 路时右下角在 (280, 340)，(576, 636) 已经在棋盘外。
    expect(hitGrid(grid, { x: 276, y: 336 }, 12, 9)).toBe('br');
    expect(hitGrid(grid, { x: 576, y: 636 }, 12, 9)).toBeNull();
  });
});
