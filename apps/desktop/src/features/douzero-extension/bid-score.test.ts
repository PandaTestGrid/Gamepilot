import { describe, expect, it } from 'vitest';

import { BID_THRESHOLDS, minimumHands, scoreHand } from './bid-score';

describe('minimumHands 最少几手出完', () => {
  it('顺子、连对、飞机、三带、炸弹、王炸', () => {
    expect(minimumHands([3, 4, 5, 6, 7, 8, 9, 10])).toBe(1);
    expect(minimumHands([3, 3, 4, 4, 5, 5])).toBe(1);
    expect(minimumHands([3, 3, 3, 4])).toBe(1);
    expect(minimumHands([3, 3, 3, 4, 4])).toBe(1);
    expect(minimumHands([3, 3, 3, 4, 4, 4, 5, 6])).toBe(1);
    expect(minimumHands([9, 9, 9, 9])).toBe(1);
    expect(minimumHands([20, 30])).toBe(1);
    expect(minimumHands([20, 30, 9, 9, 9, 9])).toBe(2);
  });

  it('散牌一张一手，2 和单王各算一手，三张的 2 也能带牌', () => {
    expect(minimumHands([3, 5, 7, 9, 11, 13])).toBe(6);
    expect(minimumHands([17, 20, 3])).toBe(3);
    expect(minimumHands([17, 17, 17, 3])).toBe(1);
  });

  it('拆法取最少：一串顺子比拆成单张省手数', () => {
    const cards = [3, 4, 5, 6, 7, 8, 9, 9, 11, 13];
    expect(minimumHands(cards)).toBeLessThanOrEqual(4);
  });
});

describe('scoreHand 叫牌建议', () => {
  const strong = [20, 30, 17, 17, 14, 14, 14, 14, 13, 13, 12, 11, 10, 9, 8, 7, 6];
  const medium = [30, 17, 17, 14, 14, 13, 13, 12, 12, 10, 10, 9, 9, 8, 7, 5, 4];
  const weak = [3, 4, 6, 7, 9, 10, 12, 13, 14, 3, 5, 8, 11, 6, 9, 12, 4];
  // 小王 + 两个 2，牌型紧凑（6 手）：叫 2 分
  const solid = [20, 17, 17, 14, 14, 13, 12, 11, 10, 9, 8, 8, 7, 6, 6, 5, 4];
  // 大王 + 2 + 长顺子 + 对子（4 手）：叫 3 分
  const compact = [30, 17, 14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 3, 4, 5];

  it('王炸 + 炸弹 + 两个 2：叫 3 分', () => {
    const result = scoreHand(strong);
    expect(result.rocket).toBe(true);
    expect(result.bombs).toBe(2);
    expect(result.twos).toBe(2);
    expect(result.bid).toBe(3);
  });

  it('大王和两个 2 但小单牌太多会拉低牌力；牌型紧凑才叫 2 分以上', () => {
    expect(scoreHand(medium).bid).toBeLessThanOrEqual(1);
    expect(scoreHand(medium).score).toBeGreaterThan(scoreHand(weak).score);
    expect(scoreHand(solid).bid).toBeGreaterThanOrEqual(2);
    expect(scoreHand(compact).bid).toBe(3);
  });

  it('没有王、没有 2、一堆散牌：不叫', () => {
    const result = scoreHand(weak);
    expect(result.twos).toBe(0);
    expect(result.bid).toBe(0);
  });

  it('四张 2 是炸弹，不再按每张 2 计分；只有单王不算王炸', () => {
    const fours = scoreHand([17, 17, 17, 17, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 20]);
    expect(fours.twos).toBe(0);
    expect(fours.bombs).toBe(1);
    expect(fours.rocket).toBe(false);
    expect(scoreHand([30, 3, 5, 7, 9, 11, 13, 4, 6, 8, 10, 12, 14, 3, 5, 7, 9]).score).toBeGreaterThan(
      scoreHand([3, 5, 7, 9, 11, 13, 4, 6, 8, 10, 12, 14, 3, 5, 7, 9, 11]).score,
    );
  });

  it('分数越高叫分不会更低，阈值从高到低', () => {
    const levels = BID_THRESHOLDS.map(([level]) => level);
    expect(levels).toEqual([3, 2, 1]);
    const values = BID_THRESHOLDS.map(([, threshold]) => threshold);
    expect([...values].sort((a, b) => b - a)).toEqual(values);
    const bids = [weak, medium, solid, strong].map((cards) => scoreHand(cards).bid);
    expect([...bids].sort((a, b) => a - b)).toEqual(bids);
  });
});
