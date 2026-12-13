import { describe, expect, it } from 'vitest';

import type { SeatRegionMap } from './sdk';
import {
  defaultSeatRegions,
  seatOfRegion,
  seatsForRegions,
  swapSideSeats,
  validSeatRegions,
} from './seat-regions';

describe('座位与识别区域绑定', () => {
  it('默认一人读一个出牌区', () => {
    expect(defaultSeatRegions()).toEqual({ self: 'self', up: 'up', down: 'down' });
    expect(validSeatRegions(defaultSeatRegions())).toBe(true);
  });

  it('拒绝重复绑定或缺键的值', () => {
    expect(validSeatRegions({ self: 'self', up: 'self', down: 'down' })).toBe(false);
    expect(validSeatRegions({ self: 'self', up: 'up' })).toBe(false);
    expect(validSeatRegions({ self: 'self', up: 'up', down: 'bottom' })).toBe(false);
    expect(validSeatRegions(null)).toBe(false);
  });

  it('交换上家下家只换两侧，不影响我自己', () => {
    const swapped = swapSideSeats({ self: 'self', up: 'up', down: 'down' });
    expect(swapped).toEqual({ self: 'self', up: 'down', down: 'up' });
    expect(swapSideSeats(swapped)).toEqual(defaultSeatRegions());
  });

  it('识别结果按绑定落到正确座位', () => {
    // 画面左右反了：上家其实在下家框里
    const map: SeatRegionMap = { self: 'self', up: 'down', down: 'up' };
    const observed = { self: [5], up: [6], down: [7], bottom: [3, 4, 5] };
    expect(seatsForRegions(map, observed)).toEqual({ self: [5], down: [6], up: [7], bottom: [3, 4, 5] });
  });

  it('绑定改变后，座位和出牌区反过来对应', () => {
    const map: SeatRegionMap = { self: 'self', up: 'down', down: 'up' };
    expect(seatOfRegion(map, 'up')).toBe('down');
    expect(seatOfRegion(map, 'down')).toBe('up');
  });
});

