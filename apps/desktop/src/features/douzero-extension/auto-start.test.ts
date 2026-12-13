import { expect, it } from 'vitest';

import { decideStart, isNewDeal, START_STABLE_FRAMES, type StartReading } from './auto-start';

const farmerHand = [3, 3, 4, 4, 5, 5, 6, 6, 7, 8, 9, 10, 11, 12, 13, 14, 17];
const landlordHand = [...farmerHand, 20, 30, 17].slice(0, 20);
const times = (reading: StartReading, count = START_STABLE_FRAMES): StartReading[] => Array.from({ length: count }, () => reading);

it('手牌 20 张：直接是我做地主；要手牌和底牌连续几帧都一致才开局', () => {
  const reading = { hand: landlordHand, bottom: [20, 30, 3] };
  expect(decideStart(times(reading), null)).toEqual({
    landlord: 'self',
    initialHand: [...landlordHand].sort((a, b) => a - b),
    bottom: [3, 20, 30],
  });
  expect(decideStart(times(reading, START_STABLE_FRAMES - 1), null)).toBeNull();
  expect(decideStart([...times(reading, 2), { ...reading, hand: landlordHand.slice(1) }], null)).toBeNull();
});

it('手牌 17 张：用点座位选好的地主，没选就看谁先出了牌', () => {
  const base = { hand: farmerHand, bottom: [3, 4, 5] };
  expect(decideStart(times(base), 'down')?.landlord).toBe('down');
  expect(decideStart(times(base), null)).toBeNull();
  expect(decideStart(times({ ...base, up: [6, 7, 8, 9, 10] }), null)?.landlord).toBe('up');
  expect(decideStart(times({ ...base, down: [9] }), null)?.landlord).toBe('down');
  // 两家都有牌：分不清谁先出，不猜
  expect(decideStart(times({ ...base, up: [6], down: [9] }), null)).toBeNull();
  // 选了「我」却只有 17 张：不合法，按画面里先出牌的人判断
  expect(decideStart(times({ ...base, down: [9] }), 'self')?.landlord).toBe('down');
});

it('手牌或底牌张数不对不开局', () => {
  expect(decideStart(times({ hand: farmerHand.slice(1), bottom: [3, 4, 5] }), 'up')).toBeNull();
  expect(decideStart(times({ hand: farmerHand, bottom: [3, 4] }), 'up')).toBeNull();
  expect(decideStart(times({ hand: farmerHand }), 'up')).toBeNull();
});

it('换局：上一局结束，或稳定读到满手牌而记录里的手牌已经少于 17 张', () => {
  const full = times({ hand: farmerHand });
  expect(isNewDeal({ over: true, hand: [] }, [])).toBe(true);
  expect(isNewDeal({ over: false, hand: [3, 4, 5] }, full)).toBe(true);
  expect(isNewDeal({ over: false, hand: farmerHand }, full)).toBe(false);
  expect(isNewDeal({ over: false, hand: [3, 4, 5] }, times({ hand: [3, 4] }))).toBe(false);
  expect(isNewDeal({ over: false, hand: [3, 4, 5] }, full.slice(0, 2))).toBe(false);
});
