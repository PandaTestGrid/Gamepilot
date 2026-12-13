import { expect, it } from 'vitest';

import { defaultRecognizer } from './recognizer-settings';
import { markedClockSeat } from './clock-turn';
import { classifierRequest, clockRegionRequests, regionRequests } from './use-assistant-recognition';
import type { Settings } from './sdk';

const box = (x: number) => ({ x, y: 0.2, width: 0.1, height: 0.2 });
const config: Settings = {
  regions: {
    hand: box(0.1),
    up: box(0.5),
    clockUp: box(0.3),
    clockSelf: box(0.45),
  },
  recognizer: { ...defaultRecognizer(), locatorModel: 'loc.pt', classifierModel: 'cls-1' },
};

it('闹钟区域不当成识别牌的区域发给分类，而是单独用 clockRegions（id 去掉 clock 前缀）', () => {
  const cards = regionRequests(config, ['hand', 'up']);
  expect(cards.map((region) => region.id)).toEqual(['hand', 'up']);
  expect(clockRegionRequests(config)).toEqual([
    { id: 'up', ...box(0.3) },
    { id: 'self', ...box(0.45) },
  ]);
  const request = classifierRequest(config, 'device', cards);
  expect(request.clockRegions).toEqual(clockRegionRequests(config));
  expect(classifierRequest({ ...config, regions: { hand: box(0.1) } }, 'device', cards)).not.toHaveProperty('clockRegions');
});

it('用户标的闹钟区域对应的座位和出牌区同一套绑定', () => {
  const bound = { self: 'self', up: 'down', down: 'up' } as const;
  expect(markedClockSeat('self', bound)).toBe('self');
  expect(markedClockSeat('up', bound)).toBe('down');
  expect(markedClockSeat('down', bound)).toBe('up');
  expect(markedClockSeat('left', bound)).toBeNull();
});
