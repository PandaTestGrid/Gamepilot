import type { RegionId, Seat, SeatRegionMap } from './sdk';

/** 三个座位各自可绑定的“出牌区”识别框。 */
export type SeatRegion = 'self' | 'up' | 'down';

export const seatRegions: readonly SeatRegion[] = ['self', 'up', 'down'];

/** 默认绑定：我 ← 我的出牌，上家 ← 上家出牌，下家 ← 下家出牌。 */
export function defaultSeatRegions(): SeatRegionMap {
  return { self: 'self', up: 'up', down: 'down' };
}

/**
 * 绑定必须是一一对应：三个座位各占一个出牌区，不允许两个座位读同一个框，
 * 否则同一块像素会被记成两个人的出牌。
 */
export function validSeatRegions(value: unknown): value is SeatRegionMap {
  if (!value || typeof value !== 'object') return false;
  const raw = value as Record<string, unknown>;
  const keys = ['self', 'up', 'down'];
  if (Object.keys(raw).length !== keys.length || !keys.every((key) => key in raw)) return false;
  const picked = keys.map((key) => raw[key]);
  return (
    picked.every((item) => typeof item === 'string' && seatRegions.includes(item as SeatRegion)) &&
    new Set(picked).size === seatRegions.length
  );
}

/** 读某个座位的出牌区。 */
export function regionOfSeat(map: SeatRegionMap, seat: Seat): SeatRegion {
  return map[seat];
}

/** 反过来：这块出牌区归哪个座位（识别结果按这个落到座位）。 */
export function seatOfRegion(map: SeatRegionMap, region: SeatRegion): Seat {
  return (['self', 'up', 'down'] as Seat[]).find((seat) => map[seat] === region) ?? region;
}

/** 交换上家与下家（画面里左右站位相反时，一次点击即可）。 */
export function swapSideSeats(map: SeatRegionMap): SeatRegionMap {
  return { ...map, up: map.down, down: map.up };
}

/** 把识别结果从“区域 id”改写成“座位 id”，一手牌才会记到正确的人头上。 */
export function seatsForRegions(
  map: SeatRegionMap,
  regions: Partial<Record<RegionId, number[]>>,
): Partial<Record<RegionId, number[]>> {
  const out: Partial<Record<RegionId, number[]>> = {};
  for (const [region, cards] of Object.entries(regions)) {
    if (!cards) continue;
    const target = seatRegions.includes(region as SeatRegion)
      ? seatOfRegion(map, region as SeatRegion)
      : region;
    out[target as RegionId] = cards;
  }
  return out;
}

