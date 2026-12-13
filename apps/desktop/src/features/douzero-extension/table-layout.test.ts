import { describe, expect, it } from 'vitest';

import {
  BOTTOM_CARD,
  HAND_CARD,
  PLAYED_CARD,
  VIEW_H,
  VIEW_W,
  ZONES,
  adviceIndices,
  bottomLayout,
  chipRects,
  handLayout,
  isJoker,
  playedLayout,
  rankCenter,
  rankGlyph,
  rankLabel,
  rowLayout,
  sameCards,
  sortDescending,
} from './table-layout';

describe('rank 字形', () => {
  it('普通牌和王的字形', () => {
    expect([3, 10, 11, 12, 13, 14, 17].map(rankGlyph)).toEqual(['3', '10', 'J', 'Q', 'K', 'A', '2']);
    expect(rankGlyph(20)).toBe('小');
    expect(rankGlyph(30)).toBe('大');
    expect(rankCenter(20)).toBe('小王');
    expect(rankCenter(30)).toBe('大王');
    expect(rankLabel(17)).toBe('2');
    expect(isJoker(20) && isJoker(30)).toBe(true);
    expect(isJoker(17)).toBe(false);
  });
});

describe('sortDescending', () => {
  it('从大到小且不改动入参', () => {
    const hand = [3, 30, 17, 3, 14, 20, 10];
    expect(sortDescending(hand)).toEqual([30, 20, 17, 14, 10, 3, 3]);
    expect(hand).toEqual([3, 30, 17, 3, 14, 20, 10]);
  });
});

describe('rowLayout', () => {
  it('空行与单张', () => {
    expect(rowLayout({ count: 0, cardWidth: 50, available: 400 })).toEqual({ xs: [], step: 0, width: 0 });
    const one = rowLayout({ count: 1, cardWidth: 50, available: 400, origin: 10 });
    expect(one.xs).toEqual([185]);
    expect(one.width).toBe(50);
  });

  it('空间够时按偏好错开并居中', () => {
    const row = rowLayout({ count: 3, cardWidth: 100, available: 500, preferredStep: 60 });
    expect(row.step).toBe(60);
    expect(row.width).toBe(220);
    expect(row.xs).toEqual([140, 200, 260]);
  });

  it('默认错开是牌宽的 0.62', () => {
    expect(rowLayout({ count: 2, cardWidth: 100, available: 1000 }).step).toBeCloseTo(62);
  });

  it('放不下就压缩到刚好铺满', () => {
    const row = rowLayout({ count: 20, cardWidth: 84, available: 952, origin: 24 });
    expect(row.step).toBeCloseTo((952 - 84) / 19);
    expect(row.xs[0]).toBeCloseTo(24);
    expect(row.xs[19]! + 84).toBeCloseTo(24 + 952);
    expect(row.xs.every((x, i) => i === 0 || x > row.xs[i - 1]!)).toBe(true);
  });

  it('压缩有下限（牌宽的 12%）', () => {
    const row = rowLayout({ count: 50, cardWidth: 100, available: 200 });
    expect(row.step).toBeCloseTo(12);
  });

  it('对齐：start / end / center', () => {
    const base = { count: 2, cardWidth: 50, available: 300, origin: 100, preferredStep: 30 };
    expect(rowLayout({ ...base, align: 'start' }).xs).toEqual([100, 130]);
    expect(rowLayout({ ...base, align: 'end' }).xs).toEqual([320, 350]);
    expect(rowLayout({ ...base, align: 'center' }).xs).toEqual([210, 240]);
  });

  it('行宽永远不超出可用宽度（1..20 张）', () => {
    for (let count = 1; count <= 20; count += 1) {
      const row = handLayout(count);
      expect(row.xs[0]).toBeGreaterThanOrEqual(ZONES.hand.x - 1e-9);
      expect(row.xs[count - 1]! + HAND_CARD.width).toBeLessThanOrEqual(ZONES.hand.x + ZONES.hand.width + 1e-9);
    }
  });

  it('手牌 17 张不需要压缩，20 张需要', () => {
    expect(handLayout(17).step).toBeCloseTo(HAND_CARD.width * 0.62);
    expect(handLayout(20).step).toBeLessThan(HAND_CARD.width * 0.62);
  });

  it('各出牌区落在自己的区域内，上家靠左、下家靠右', () => {
    for (const seat of ['up', 'down', 'self'] as const) {
      const zone = ZONES.played[seat];
      const row = playedLayout(seat, 20);
      expect(row.xs[0]).toBeGreaterThanOrEqual(zone.x - 1e-9);
      expect(row.xs[19]! + PLAYED_CARD.width).toBeLessThanOrEqual(zone.x + zone.width + 1e-9);
    }
    expect(playedLayout('up', 3).xs[0]).toBe(ZONES.played.up.x);
    const down = playedLayout('down', 3);
    expect(down.xs[2]! + PLAYED_CARD.width).toBeCloseTo(ZONES.played.down.x + ZONES.played.down.width);
    const self = playedLayout('self', 1);
    expect(self.xs[0]! + PLAYED_CARD.width / 2).toBeCloseTo(ZONES.played.self.x + ZONES.played.self.width / 2);
  });

  it('底牌 3 张居中', () => {
    const row = bottomLayout(3);
    expect(row.xs).toHaveLength(3);
    const middle = (row.xs[0]! + row.xs[2]! + BOTTOM_CARD.width) / 2;
    expect(middle).toBeCloseTo(ZONES.bottom.x + ZONES.bottom.width / 2);
  });
});

describe('adviceIndices', () => {
  it('重复点数只取建议里的张数，从左边取', () => {
    expect(adviceIndices([4, 3, 3, 2], [3])).toEqual([1]);
    expect(adviceIndices([5, 4, 3, 3], [3, 3])).toEqual([2, 3]);
    expect(adviceIndices([5, 4, 4, 4, 3], [4, 4])).toEqual([1, 2]);
  });

  it('多个点数（如三带一）', () => {
    expect(adviceIndices([17, 9, 9, 9, 5, 3], [9, 9, 9, 5])).toEqual([1, 2, 3, 4]);
  });

  it('建议里的牌手上不够时只取有的', () => {
    expect(adviceIndices([5, 3], [5, 5, 7])).toEqual([0]);
  });

  it('空建议与 null 不选任何牌', () => {
    expect(adviceIndices([5, 4], [])).toEqual([]);
    expect(adviceIndices([5, 4], null)).toEqual([]);
  });

  it('不改动入参', () => {
    const hand = [5, 5];
    const advice = [5];
    adviceIndices(hand, advice);
    expect(hand).toEqual([5, 5]);
    expect(advice).toEqual([5]);
  });
});

describe('chipRects', () => {
  it('15 格、按 3..大王 顺序、等宽不重叠且都在顶部条内', () => {
    const chips = chipRects();
    expect(chips.map((chip) => chip.rank)).toEqual([3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 17, 20, 30]);
    chips.forEach((chip, index) => {
      expect(chip.width).toBeCloseTo(chips[0]!.width);
      if (index > 0) expect(chip.x).toBeGreaterThan(chips[index - 1]!.x + chip.width - 1e-9);
      expect(chip.y).toBe(ZONES.chips.y);
    });
    expect(chips[0]!.x).toBeCloseTo(ZONES.chips.x);
    expect(chips[14]!.x + chips[14]!.width).toBeCloseTo(ZONES.chips.x + ZONES.chips.width);
  });
});

describe('几何布局', () => {
  it('所有区域在 viewBox 内且纵向不互相重叠', () => {
    const rects = [
      ZONES.chips,
      ZONES.bottom,
      ZONES.badge.up,
      ZONES.badge.down,
      ZONES.badge.self,
      ZONES.played.up,
      ZONES.played.down,
      ZONES.played.self,
      ZONES.hand,
      ZONES.pill,
    ];
    for (const rect of rects) {
      expect(rect.x).toBeGreaterThanOrEqual(0);
      expect(rect.y).toBeGreaterThanOrEqual(0);
      expect(rect.x + rect.width).toBeLessThanOrEqual(VIEW_W);
      expect(rect.y + rect.height).toBeLessThanOrEqual(VIEW_H);
    }
    expect(ZONES.chips.y + ZONES.chips.height).toBeLessThan(ZONES.bottom.y);
    expect(ZONES.bottom.y + ZONES.bottom.height).toBeLessThan(ZONES.played.up.y);
    expect(ZONES.played.self.y + ZONES.played.self.height).toBeLessThan(ZONES.pill.y);
    expect(ZONES.pill.y + ZONES.pill.height).toBeLessThan(ZONES.hand.y - HAND_CARD.height * 0.12);
  });
});

describe('sameCards', () => {
  it('按内容比较', () => {
    expect(sameCards([1, 2], [1, 2])).toBe(true);
    expect(sameCards([1, 2], [2, 1])).toBe(false);
    expect(sameCards([1], [1, 1])).toBe(false);
  });
});
