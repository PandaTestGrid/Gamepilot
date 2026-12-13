/**
 * 自动出牌的纯逻辑：从手牌区的检测框里挑出要点的牌，以及判断「这手牌有没有真的打出去」。
 * 不碰 React、不碰设备，方便单测。
 */
import { gameState, type GameState } from '../douzero-extension-vendor/game-state';
import { rankName, type Box, type Detection, type Point, type RegionId } from './sdk';

/** 同一张牌被重复检出（或两个框几乎重合）的判定阈值。 */
export const DUP_IOU = 0.5;

export interface FrameSize {
  width: number;
  height: number;
}

export type CardPlan = { ok: true; taps: Point[] } | { ok: false; reason: string };

interface Candidate {
  rank: number;
  box: Box;
  confidence: number;
}

export function iou(a: Box, b: Box): number {
  const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  if (width <= 0 || height <= 0) return 0;
  const inter = width * height;
  return inter / (a.width * a.height + b.width * b.height - inter);
}

function normalized(box: Box, size?: FrameSize): Box | null {
  const values = [box.x, box.y, box.width, box.height];
  if (!values.every(Number.isFinite) || box.width <= 0 || box.height <= 0) return null;
  if (size && !(size.width > 0 && size.height > 0)) return null;
  const out = size
    ? { x: box.x / size.width, y: box.y / size.height, width: box.width / size.width, height: box.height / size.height }
    : box;
  const cx = out.x + out.width / 2;
  const cy = out.y + out.height / 2;
  return cx >= 0 && cx <= 1 && cy >= 0 && cy <= 1 ? out : null;
}

const center = (box: Box): Point => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 });

/**
 * 按推荐的出牌（点数多重集）挑出手牌区里要点的牌框，返回从左到右的点击点（框中心，归一化 0..1）。
 *
 * 手牌是叠成扇形的，检测框只盖住每张牌露出来的那个角，点框中心就点中了这张牌。
 * - `size` 给了就把像素框换算成归一化；不给就认为检测框已经是 0..1。
 * - 同点数的重复命中（IoU 过高）按置信度去重；同点数不够用时取最左边的几张。
 * - 选中的框之间、或选中的框与别的点数的框重叠过多时认为分不清是哪张，返回失败。
 */
export function planCardTaps(
  detections: readonly Detection[] | undefined,
  action: readonly number[],
  regionId: RegionId = 'hand',
  size?: FrameSize,
): CardPlan {
  if (!action.length) return { ok: true, taps: [] };
  const found: Candidate[] = [];
  for (const detection of detections ?? []) {
    if (detection.regionId !== regionId) continue;
    const rank = gameState.parseRank(detection.label);
    if (rank === null) continue;
    const box = normalized(detection.box, size);
    if (!box) continue;
    found.push({ rank, box, confidence: Number.isFinite(detection.confidence) ? detection.confidence : 0 });
  }
  // 同一张牌被重复命中：同点数且重叠过多的只留置信度最高的。
  found.sort((a, b) => b.confidence - a.confidence);
  const kept: Candidate[] = [];
  for (const item of found)
    if (!kept.some((other) => other.rank === item.rank && iou(other.box, item.box) > DUP_IOU)) kept.push(item);
  kept.sort((a, b) => a.box.x - b.box.x || a.box.y - b.box.y);

  const need = new Map<number, number>();
  for (const rank of action) need.set(rank, (need.get(rank) ?? 0) + 1);
  const picked: Candidate[] = [];
  for (const [rank, count] of need) {
    const pool = kept.filter((item) => item.rank === rank);
    if (pool.length < count) return { ok: false, reason: `手牌里找不到足够的 ${rankName(rank)}` };
    picked.push(...pool.slice(0, count));
  }
  for (const item of picked) {
    if (kept.some((other) => other !== item && iou(other.box, item.box) > DUP_IOU))
      return { ok: false, reason: `${rankName(item.rank)} 的牌框和别的牌重叠，分不清` };
  }
  picked.sort((a, b) => a.box.x - b.box.x || a.box.y - b.box.y);
  return { ok: true, taps: picked.map((item) => center(item.box)) };
}

/** 识别到的手牌张数；手牌区没识别（undefined）返回 null。 */
export function handCount(latest: Partial<Record<RegionId, number[]>> | undefined): number | null {
  const hand = latest?.hand;
  return Array.isArray(hand) ? hand.length : null;
}

/** 打出 `played` 张之后手里应该剩几张；不知道出牌前张数返回 null。 */
export function expectedAfter(before: number | null, played: number): number | null {
  return before === null ? null : before - played;
}

/** 牌桌状态键：轮到谁、手牌、出牌历史长度与最后一手、是否结束。不含待确认项。 */
export function tableKey(game: GameState): string {
  const last = game.history.at(-1);
  const tail = last ? `${last.seat}:${last.cards.join(',')}` : '';
  return `${game.turn}|${game.over ? 1 : 0}|${game.hand.join(',')}|${game.history.length}|${tail}`;
}

/** 分析状态键：牌桌状态 + 待确认项数量。同一个状态只分析一次。 */
export function stateKey(game: GameState): string {
  return `${tableKey(game)}|${game.pending.length}`;
}

/** 出牌前的快照，用来判断这手牌有没有打出去。 */
export interface Snapshot {
  live: number | null;
  game: number;
  history: number;
  table: string;
}

export function snapshot(latest: Partial<Record<RegionId, number[]>> | undefined, game: GameState): Snapshot {
  return { live: handCount(latest), game: game.hand.length, history: game.history.length, table: tableKey(game) };
}

export type Landing = 'landed' | 'changed';

/**
 * 出牌后的画面判断：
 * - landed：识别到的手牌少了 `action.length` 张、牌局历史多了我们自己的出牌/不出、或已经不是我方回合。
 * - changed：牌桌变了（对手/手牌不一样）但不是我们的出牌，这一步作废。
 * - null：还看不出来。
 */
export function landing(
  before: Snapshot,
  action: readonly number[],
  latest: Partial<Record<RegionId, number[]>> | undefined,
  game: GameState,
): Landing | null {
  if (game.turn !== 'self') return 'landed';
  if (game.history.slice(before.history).some((entry) => entry.seat === 'self')) return 'landed';
  if (action.length) {
    const live = expectedAfter(before.live, action.length);
    const now = handCount(latest);
    if (live !== null && now !== null && now <= live) return 'landed';
    if (game.hand.length <= before.game - action.length) return 'landed';
  }
  return tableKey(game) === before.table ? null : 'changed';
}
