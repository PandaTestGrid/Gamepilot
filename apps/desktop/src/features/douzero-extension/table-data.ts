/**
 * 把识别 / 记牌 / 模型的结果整理成牌桌要画的数据。纯函数：没有牌局时只画识别到的内容，
 * 有牌局时用牌局状态（手牌、底牌、各家最近一手、剩余张数、记牌器）。
 */
import type { GameState } from '../douzero-extension-vendor/game-state';
import { regionOfSeat } from './seat-regions';
import type { RegionId, Seat, Settings } from './sdk';
import type { TableViewProps } from './TableView';

export interface TableSource {
  latest: Partial<Record<RegionId, number[]>>;
  game: GameState | null;
  advice: { action: number[] } | null;
  settings: Pick<Settings, 'seatRegions'>;
  /** 还没有牌局时，点座位选好的地主。 */
  landlordChoice?: Seat | null;
}

const SEATS: readonly Seat[] = ['self', 'up', 'down'];
const EMPTY: readonly number[] = [];

function unseenCounts(unknown: readonly number[]): Record<number, number> {
  const counts: Record<number, number> = {};
  for (const rank of unknown) counts[rank] = (counts[rank] ?? 0) + 1;
  return counts;
}

export function tableProps(source: TableSource): TableViewProps {
  const { game, latest, advice } = source;
  if (!game) {
    const seatRegions = source.settings.seatRegions;
    const played = Object.fromEntries(
      SEATS.map((seat) => [seat, (seatRegions ? latest[regionOfSeat(seatRegions, seat)] : undefined) ?? EMPTY]),
    ) as Record<Seat, readonly number[]>;
    return {
      hand: latest.hand ?? EMPTY,
      bottom: latest.bottom ?? EMPTY,
      played,
      passed: { self: false, up: false, down: false },
      remaining: null,
      landlord: source.landlordChoice ?? null,
      turn: null,
      advice: null,
      unseen: null,
    };
  }
  const played: Record<Seat, readonly number[]> = { self: EMPTY, up: EMPTY, down: EMPTY };
  const passed: Record<Seat, boolean> = { self: false, up: false, down: false };
  const seen = new Set<Seat>();
  for (let index = game.history.length - 1; index >= 0 && seen.size < SEATS.length; index -= 1) {
    const play = game.history[index]!;
    if (seen.has(play.seat)) continue;
    seen.add(play.seat);
    played[play.seat] = play.cards;
    passed[play.seat] = play.cards.length === 0;
  }
  const myTurn = !game.over && game.turn === 'self';
  return {
    hand: game.hand,
    bottom: game.bottom,
    played,
    passed,
    remaining: game.remaining,
    landlord: game.landlord,
    turn: game.over ? null : game.turn,
    advice: myTurn && advice ? advice.action : null,
    unseen: unseenCounts(game.unknown),
  };
}
