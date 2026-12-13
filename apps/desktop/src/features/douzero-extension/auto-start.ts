/**
 * 自动开局 / 自动换局：不需要「设置牌局」，按画面连续几帧稳定的读数决定。纯函数。
 *
 * 开局条件（连续 START_STABLE_FRAMES 帧读数完全一致）：
 * - 手牌 17 张（农民）或 20 张（地主），三张底牌读到 3 张；
 * - 地主：手牌 20 张就是我；17 张时用点座位选好的地主，没选就看上家/下家谁先出了牌（先出的是地主）。
 */
import type { Seat } from './sdk';

export const START_STABLE_FRAMES = 3;

/** 一帧里和开局有关的读数；上家/下家已经按座位绑定换算过。 */
export interface StartReading {
  hand?: readonly number[];
  bottom?: readonly number[];
  up?: readonly number[];
  down?: readonly number[];
}

export interface StartDecision {
  landlord: Seat;
  initialHand: number[];
  bottom: number[];
}

const sorted = (cards: readonly number[] | undefined): number[] => [...(cards ?? [])].sort((a, b) => a - b);
const signature = (cards: readonly number[] | undefined): string => sorted(cards).join(',');

function stable(readings: readonly StartReading[]): readings is StartReading[] {
  return readings.length >= START_STABLE_FRAMES;
}

/** 最近 N 帧里某个字段读数完全一致才算稳定。 */
function steady(readings: readonly StartReading[], key: keyof StartReading): number[] | null {
  const recent = readings.slice(-START_STABLE_FRAMES);
  if (!stable(recent)) return null;
  const first = signature(recent[0]![key]);
  return recent.every((item) => signature(item[key]) === first) ? sorted(recent[0]![key]) : null;
}

export function decideStart(readings: readonly StartReading[], chosen: Seat | null): StartDecision | null {
  const hand = steady(readings, 'hand');
  const bottom = steady(readings, 'bottom');
  if (!hand || !bottom || bottom.length !== 3 || (hand.length !== 17 && hand.length !== 20)) return null;
  if (hand.length === 20) return { landlord: 'self', initialHand: hand, bottom };
  if (chosen && chosen !== 'self') return { landlord: chosen, initialHand: hand, bottom };
  const up = steady(readings, 'up');
  const down = steady(readings, 'down');
  if (up?.length && !down?.length) return { landlord: 'up', initialHand: hand, bottom };
  if (down?.length && !up?.length) return { landlord: 'down', initialHand: hand, bottom };
  return null;
}

/**
 * 是不是已经换了一局：上一局结束了；或者画面上稳定读到一副满手牌（17/20 张），而记录里的手牌已经打到少于 17 张——
 * 一局里手牌只会变少，不会重新变回满手。
 */
export function isNewDeal(game: { over: boolean; hand: readonly number[] }, readings: readonly StartReading[]): boolean {
  if (game.over) return true;
  const hand = steady(readings, 'hand');
  return !!hand && (hand.length === 17 || hand.length === 20) && game.hand.length < 17;
}
