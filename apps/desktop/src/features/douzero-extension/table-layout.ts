/**
 * 虚拟牌桌的纯函数与几何：点数字形、排序、一行牌的 x 坐标、建议牌到手牌下标的映射。
 * 所有坐标都在同一个 viewBox（VIEW_W × VIEW_H）内，组件只负责把它们画出来。
 */
import { ranks, rankName, type Seat } from './sdk';

export const VIEW_W = 1000;
export const VIEW_H = 640;

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface CardSize {
  width: number;
  height: number;
}

export const HAND_CARD: CardSize = { width: 84, height: 118 };
export const PLAYED_CARD: CardSize = { width: 52, height: 73 };
export const BOTTOM_CARD: CardSize = { width: 44, height: 62 };
/** 推荐牌抬起的高度占牌高的比例。 */
export const RAISE_RATIO = 0.12;
/** 相邻两张牌的错开距离占牌宽的比例（空间够时）。 */
export const STEP_RATIO = 0.62;

export const ZONES = {
  chips: { x: 24, y: 14, width: 952, height: 44 },
  bottom: { x: 380, y: 78, width: 240, height: BOTTOM_CARD.height },
  hand: { x: 24, y: 500, width: 952, height: HAND_CARD.height },
  pill: { x: 440, y: 442, width: 120, height: 28 },
  badge: {
    up: { x: 24, y: 150, width: 160, height: 108 },
    down: { x: 816, y: 150, width: 160, height: 108 },
    self: { x: 24, y: 312, width: 160, height: 108 },
  } satisfies Record<Seat, Rect>,
  played: {
    up: { x: 204, y: 167, width: 276, height: PLAYED_CARD.height },
    down: { x: 520, y: 167, width: 276, height: PLAYED_CARD.height },
    self: { x: 250, y: 330, width: 500, height: PLAYED_CARD.height },
  } satisfies Record<Seat, Rect>,
} as const;

/** 一行牌在区域内的对齐方式。 */
export type RowAlign = 'start' | 'center' | 'end';

export const SEAT_ALIGN: Record<Seat, RowAlign> = { up: 'start', down: 'end', self: 'center' };

/** 牌角上的字形：普通牌是点数，王只写「小/大」。 */
export function rankGlyph(rank: number): string {
  if (rank === 20) return '小';
  if (rank === 30) return '大';
  return rankName(rank);
}

/** 牌面中央的字形：普通牌是点数，王写「小王/大王」（竖排）。 */
export function rankCenter(rank: number): string {
  return rankName(rank);
}

export function isJoker(rank: number): boolean {
  return rank === 20 || rank === 30;
}

/** 无障碍名称：J、小王 …… */
export function rankLabel(rank: number): string {
  return rankName(rank);
}

/** 从大到小的显示顺序（大王最左）；不改动入参。 */
export function sortDescending(cards: readonly number[]): number[] {
  return [...cards].sort((a, b) => b - a);
}

export interface RowLayout {
  /** 每张牌左上角 x（与区域同一坐标系）。 */
  xs: number[];
  /** 相邻两张牌的错开距离。 */
  step: number;
  /** 整行占用的宽度。 */
  width: number;
}

/**
 * 一行牌的 x 坐标：先按 `preferredStep` 排，放不下就压缩到刚好铺满 `available`，
 * 最多不让牌错开小于牌宽的 12%。`origin` 是区域左边缘。
 */
export function rowLayout(options: {
  count: number;
  cardWidth: number;
  available: number;
  origin?: number;
  align?: RowAlign;
  preferredStep?: number;
}): RowLayout {
  const { count, cardWidth, available } = options;
  const origin = options.origin ?? 0;
  const align = options.align ?? 'center';
  if (count <= 0) return { xs: [], step: 0, width: 0 };
  const preferred = options.preferredStep ?? cardWidth * STEP_RATIO;
  const fitting = count > 1 ? (available - cardWidth) / (count - 1) : preferred;
  const step = count > 1 ? Math.min(preferred, Math.max(fitting, cardWidth * 0.12)) : 0;
  const width = cardWidth + step * (count - 1);
  const slack = available - width;
  const offset = align === 'start' ? 0 : align === 'end' ? slack : slack / 2;
  const left = origin + offset;
  return { xs: Array.from({ length: count }, (_, index) => left + index * step), step, width };
}

/**
 * 把建议牌（点数多重集）映射到手牌下标：对建议里的每个点数，从左边取该点数的前 n 张。
 * `hand` 必须是显示顺序（已排序）。返回升序的下标。
 */
export function adviceIndices(hand: readonly number[], advice: readonly number[] | null): number[] {
  if (!advice?.length) return [];
  const need = new Map<number, number>();
  for (const rank of advice) need.set(rank, (need.get(rank) ?? 0) + 1);
  const picked: number[] = [];
  hand.forEach((rank, index) => {
    const left = need.get(rank) ?? 0;
    if (left <= 0) return;
    need.set(rank, left - 1);
    picked.push(index);
  });
  return picked;
}

/** 记牌器 15 个小格的矩形（从 3 到 大王，与 `ranks` 同序）。 */
export function chipRects(): Array<Rect & { rank: number }> {
  const { x, y, width, height } = ZONES.chips;
  const gap = 5;
  const chipWidth = (width - gap * (ranks.length - 1)) / ranks.length;
  return ranks.map((rank, index) => ({ rank, x: x + index * (chipWidth + gap), y, width: chipWidth, height }));
}

/** 记牌器格子上的字形：王只写「小/大」。 */
export function chipGlyph(rank: number): string {
  return rankGlyph(rank);
}

/** 底牌 3 张（或 3 个占位）的 x 坐标，居中。 */
export function bottomLayout(count = 3): RowLayout {
  return rowLayout({
    count,
    cardWidth: BOTTOM_CARD.width,
    available: ZONES.bottom.width,
    origin: ZONES.bottom.x,
    preferredStep: BOTTOM_CARD.width * 1.25,
  });
}

/** 某个座位的最近一手出牌行。 */
export function playedLayout(seat: Seat, count: number): RowLayout {
  const zone = ZONES.played[seat];
  return rowLayout({
    count,
    cardWidth: PLAYED_CARD.width,
    available: zone.width,
    origin: zone.x,
    align: SEAT_ALIGN[seat],
    preferredStep: PLAYED_CARD.width * 0.6,
  });
}

/** 我的手牌行。 */
export function handLayout(count: number): RowLayout {
  return rowLayout({
    count,
    cardWidth: HAND_CARD.width,
    available: ZONES.hand.width,
    origin: ZONES.hand.x,
  });
}

/** 数组内容是否一致（用于 React.memo 的比较，避免父组件每次传新数组就重绘）。 */
export function sameCards(a: readonly number[], b: readonly number[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  return a.every((value, index) => value === b[index]);
}
