/**
 * 闹钟（轮到谁）→ 牌局进度。纯函数；状态与副作用在 use-assistant.ts。
 *
 * 引擎在识别结果里给出画面上倒计时闹钟的位置（我 / 左 / 右）。闹钟永远停在正在行动的人旁边，
 * 所以闹钟位置就是「现在轮到谁」：它离开某人，就说明那个人已经动完了——出了牌（出牌区会有新牌）或者不要。
 */
import { gameState, type GameState } from '../douzero-extension-vendor/game-state';
import { seatOfRegion } from './seat-regions';
import type { Box, RegionId, Seat, SeatRegionMap } from './sdk';

export type ClockSide = 'self' | 'left' | 'right';

/** 闹钟要连续几次识别都在同一个位置才算数（排除动画和一闪而过的误检）。 */
export const CLOCK_STABLE_SAMPLES = 3;

/** 固定轮次：我 → 下家 → 上家 → 我。 */
const ORDER: readonly Seat[] = ['self', 'down', 'up'];

/**
 * 画面左 / 右的闹钟对应哪个座位：按上家 / 下家出牌区框在画面上的位置判断（用户可能把「上家出牌」框画在右边），
 * 再经过座位绑定换算；没有框就用默认（左 = 上家，右 = 下家）。
 */
export function clockSeat(
  side: ClockSide,
  regions: Partial<Record<RegionId, Box>>,
  seatRegions: SeatRegionMap,
): Seat {
  if (side === 'self') return 'self';
  const centre = (id: 'up' | 'down'): number | null => {
    const box = regions[id];
    return box ? box.x + box.width / 2 : null;
  };
  const up = centre('up');
  const down = centre('down');
  let region: 'up' | 'down';
  if (up !== null && down !== null && up !== down) region = (up < down) === (side === 'left') ? 'up' : 'down';
  else if (up !== null) region = up < 0.5 === (side === 'left') ? 'up' : 'down';
  else if (down !== null) region = down < 0.5 === (side === 'left') ? 'down' : 'up';
  else region = side === 'left' ? 'up' : 'down';
  return seatOfRegion(seatRegions, region);
}

/** 用户标的闹钟区域对应的座位：和出牌区同一套绑定（「上家闹钟」是上家出牌区那一侧的闹钟）。 */
export function markedClockSeat(id: string, seatRegions: SeatRegionMap): Seat | null {
  return id === 'self' || id === 'up' || id === 'down' ? seatOfRegion(seatRegions, id) : null;
}

/** 从 from 走到 to 要经过哪些座位（含 from，不含 to）。 */
function between(from: Seat, to: Seat): Seat[] {
  const out: Seat[] = [];
  for (let index = ORDER.indexOf(from); ORDER[index % ORDER.length] !== to && out.length < ORDER.length; index += 1)
    out.push(ORDER[index % ORDER.length]!);
  return out;
}

const signature = (cards: readonly number[]): string => [...cards].sort((a, b) => a - b).join(',');

/** 他的出牌区没有新牌：空白，或者还是他自己上一手的旧牌。 */
function unchanged(game: GameState, seat: Seat, reading: readonly number[] | undefined): boolean {
  const cards = reading ?? [];
  if (cards.length === 0) return true;
  const last = [...game.history].reverse().find((event) => event.seat === seat);
  return !!last && last.cards.length > 0 && signature(last.cards) === signature(cards);
}

/**
 * 闹钟已经稳定地停在 target，而牌局还停在别人身上：中间的人都动完了。
 * 每个中间的人如果出牌区没有新牌，就记成不要；有新牌（还没来得及记进牌局）、不能过牌（该他领出）、
 * 牌局有待处理项，都不推断，返回 null。中间有「我」时，还要画面上我的手牌和记录一致（我确实没出牌）才推断。
 */
export function catchUpToClock(
  game: GameState,
  target: Seat,
  readings: Partial<Record<RegionId, number[]>>,
): GameState | null {
  if (game.over || game.turn === target || game.pending.length > 0) return null;
  let next = game;
  try {
    for (const seat of between(game.turn, target)) {
      if (seat === 'self' ? signature(readings.hand ?? []) !== signature(next.hand) : !unchanged(next, seat, readings[seat]))
        return null;
      next = gameState.recordPass(next, seat);
    }
  } catch {
    return null;
  }
  return next;
}
