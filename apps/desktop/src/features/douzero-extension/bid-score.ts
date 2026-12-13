/**
 * 手牌打分与叫牌建议：拿到 17 张牌，判断叫几分。纯函数，不用任何模型。
 *
 * 思路参考「剩余牌手数」（知乎文章《斗地主之用蚁群算法整理牌型-如何进行牌力估计》），适配三人一副牌斗地主：
 * - 每手牌估一个「剩余牌手数」∈ [-1, 1]：
 *   - 越接近 +1：小牌，出出去需要自己消耗牌权/炸弹；
 *   - 越接近 -1：大牌，打出去能收回牌权或逼对方出炸弹；
 *   - 0：中性牌，容易顺出去。
 * - 同类型牌累加，且非炸弹类型设下限（牌力过剩截断，比如再多的大对子也挡不住三带），
 *   炸弹/王炸不截断（能炸任意牌型）。
 * - 枚举合理拆牌方案（三张/飞机优先带走最弱的单张或对子），取「总剩余牌手数」最小的一套；
 *   总剩余牌手数越小，牌力越强。
 * - 叫分阈值按 3000 手随机 17 张牌的分布标定，衡量相对随机牌的强弱，不是胜率。
 */
import { ranks } from './sdk';

export type BidLevel = 0 | 1 | 2 | 3;

export interface HandScore {
  /** 总分（越高越适合叫/抢地主）。 */
  score: number;
  /** 最佳拆牌下的有效剩余牌手数（越小越强）。 */
  remainingHands: number;
  /** 最少几手出完。 */
  hands: number;
  bombs: number;
  rocket: boolean;
  twos: number;
  /** 建议叫几分；0 = 不叫。 */
  bid: BidLevel;
}

/** 分数 ≥ 阈值就叫对应的分（从高到低判断）。按 3000 手随机 17 张牌分位标定（50%=6.8, 75%=9.0, 90%=10.8）。 */
export const BID_THRESHOLDS: readonly (readonly [BidLevel, number])[] = [
  [3, 11.0],
  [2, 9.0],
  [1, 7.5],
];

const SMALL_JOKER = 20;
const BIG_JOKER = 30;
const TWO = 17;
/** 3..A 十二个点数，顺子、连对、飞机只能用它们。 */
const RUN_LENGTH = 12;

type PlayType = 'single' | 'pair' | 'triple' | 'straight' | 'pairStraight' | 'airplane' | 'bomb';

interface Play {
  type: PlayType;
  /** 牌型主点数（顺子/连对/飞机取最高点数）。 */
  rank: number;
  /** 连续长度（顺子 ≥5，连对 ≥3，飞机 ≥2，其余 1）。 */
  length: number;
}

/** 非炸弹类型的牌力过剩截断下限（再多同类型大牌也只能阻击该类型）。 */
const TYPE_FLOOR: Record<Exclude<PlayType, 'bomb'>, number> = {
  single: -0.95,
  pair: -0.85,
  triple: -0.85,
  straight: -0.6,
  pairStraight: -0.6,
  airplane: -0.7,
};

/** 单手牌的「剩余牌手数」估计（三人一副牌斗地主）。 */
function playCost(play: Play): number {
  const { type, rank, length } = play;
  switch (type) {
    case 'bomb':
      return rank === BIG_JOKER ? -1.4 : -1.0 - (rank - 3) * 0.015;
    case 'single': {
      if (rank === BIG_JOKER) return -0.95;
      if (rank === SMALL_JOKER) return -0.65;
      if (rank === TWO) return -0.45;
      if (rank === 14) return -0.1; // A
      if (rank === 13) return 0.15; // K
      if (rank === 12) return 0.35; // Q
      if (rank === 11) return 0.5; // J
      return Math.min(0.95, 0.6 + (10 - rank) * 0.05);
    }
    case 'pair': {
      if (rank === TWO) return -0.75;
      if (rank === 14) return -0.35;
      if (rank === 13) return -0.1;
      if (rank === 12) return 0.15;
      if (rank === 11) return 0.35;
      return Math.min(0.9, 0.5 + (10 - rank) * 0.055);
    }
    case 'triple': {
      if (rank === TWO) return -0.9;
      if (rank === 14) return -0.6;
      if (rank === 13) return -0.35;
      if (rank === 12) return -0.1;
      return Math.min(0.75, 0.15 + (11 - rank) * 0.075);
    }
    case 'straight': {
      // 顶头 A 很强，长度越长越省手数但不一定大
      const topBonus = rank === 14 ? -0.45 : rank === 13 ? -0.15 : 0.15 + (12 - rank) * 0.06;
      const lenBonus = -Math.min(0.25, (length - 5) * 0.05);
      return Math.max(-0.6, Math.min(0.7, topBonus + lenBonus));
    }
    case 'pairStraight': {
      const topBonus = rank === 14 ? -0.55 : rank === 13 ? -0.25 : 0.05 + (12 - rank) * 0.06;
      const lenBonus = -Math.min(0.2, (length - 3) * 0.06);
      return Math.max(-0.65, Math.min(0.65, topBonus + lenBonus));
    }
    case 'airplane': {
      const topBonus = rank === 14 ? -0.7 : rank === 13 ? -0.45 : -0.15 + (12 - rank) * 0.06;
      return Math.max(-0.75, Math.min(0.45, topBonus));
    }
  }
}

/** 计算一套拆牌的有效剩余牌手数（三张/飞机先带走最弱的单牌或对子，再按类型累加并做过剩截断）。 */
function evaluatePlays(plays: readonly Play[]): number {
  const singles: number[] = [];
  const pairs: number[] = [];
  let wingSlots = 0;
  let tripleSum = 0;
  let straightSum = 0;
  let pairStraightSum = 0;
  let airplaneSum = 0;
  let bombSum = 0;

  for (const play of plays) {
    const cost = playCost(play);
    switch (play.type) {
      case 'single':
        singles.push(cost);
        break;
      case 'pair':
        pairs.push(cost);
        break;
      case 'triple':
        tripleSum += cost;
        wingSlots += 1;
        break;
      case 'airplane':
        airplaneSum += cost;
        wingSlots += play.length;
        break;
      case 'straight':
        straightSum += cost;
        break;
      case 'pairStraight':
        pairStraightSum += cost;
        break;
      case 'bomb':
        bombSum += cost;
        break;
    }
  }

  // 三张/飞机优先带走剩余牌手数最大（最难出）的单张或对子
  if (wingSlots > 0) {
    const wings: { kind: 's' | 'p'; cost: number }[] = [
      ...singles.map((cost) => ({ kind: 's' as const, cost })),
      ...pairs.map((cost) => ({ kind: 'p' as const, cost })),
    ].sort((a, b) => b.cost - a.cost);
    const dropS = new Map<number, number>();
    const dropP = new Map<number, number>();
    let used = 0;
    for (const wing of wings) {
      if (used >= wingSlots || wing.cost <= 0) break;
      if (wing.kind === 's') dropS.set(wing.cost, (dropS.get(wing.cost) ?? 0) + 1);
      else dropP.set(wing.cost, (dropP.get(wing.cost) ?? 0) + 1);
      used += 1;
    }
    const filterDrop = (list: number[], drops: Map<number, number>): number => {
      let sum = 0;
      for (const cost of list) {
        const left = drops.get(cost) ?? 0;
        if (left > 0) drops.set(cost, left - 1);
        else sum += cost;
      }
      return sum;
    };
    const singleSum = filterDrop(singles, dropS);
    const pairSum = filterDrop(pairs, dropP);
    return (
      Math.max(TYPE_FLOOR.single, singleSum) +
      Math.max(TYPE_FLOOR.pair, pairSum) +
      Math.max(TYPE_FLOOR.triple, tripleSum) +
      Math.max(TYPE_FLOOR.straight, straightSum) +
      Math.max(TYPE_FLOOR.pairStraight, pairStraightSum) +
      Math.max(TYPE_FLOOR.airplane, airplaneSum) +
      bombSum
    );
  }

  const singleSum = singles.reduce((a, b) => a + b, 0);
  const pairSum = pairs.reduce((a, b) => a + b, 0);
  return (
    Math.max(TYPE_FLOOR.single, singleSum) +
    Math.max(TYPE_FLOOR.pair, pairSum) +
    Math.max(TYPE_FLOOR.triple, tripleSum) +
    Math.max(TYPE_FLOOR.straight, straightSum) +
    Math.max(TYPE_FLOOR.pairStraight, pairStraightSum) +
    Math.max(TYPE_FLOOR.airplane, airplaneSum) +
    bombSum
  );
}

type Vec = readonly [patterns: number, triples: number, others: number];

/** 序列部分（3..A，每个点数最多 3 张）拆牌的帕累托解：(总手数, 三张数, 单牌和对子数)，三张可以各带一个单牌或对子。 */
function decompose(counts: number[], memo: Map<string, Vec[]>): Vec[] {
  const first = counts.findIndex((count) => count > 0);
  if (first < 0) return [[0, 0, 0]];
  const key = counts.join('');
  const known = memo.get(key);
  if (known) return known;
  const found = new Map<string, Vec>();
  const add = (pattern: Vec, rest: number[]): void => {
    for (const tail of decompose(rest, memo)) {
      const vec: Vec = [pattern[0] + tail[0], pattern[1] + tail[1], pattern[2] + tail[2]];
      found.set(vec.join(','), vec);
    }
  };
  const take = (from: number, length: number, per: number): number[] | null => {
    if (from + length > RUN_LENGTH) return null;
    const rest = counts.slice();
    for (let index = from; index < from + length; index += 1) {
      if (rest[index]! < per) return null;
      rest[index]! -= per;
    }
    return rest;
  };
  let rest = take(first, 1, 1);
  if (rest) add([1, 0, 1], rest); // 单牌
  if ((rest = take(first, 1, 2))) add([1, 0, 1], rest); // 对子
  if ((rest = take(first, 1, 3))) add([1, 1, 0], rest); // 三张
  for (let length = 5; length <= RUN_LENGTH; length += 1)
    if ((rest = take(first, length, 1))) add([1, 0, 0], rest); // 顺子
  for (let length = 3; length <= RUN_LENGTH / 2 + 4; length += 1)
    if ((rest = take(first, length, 2))) add([1, 0, 0], rest); // 连对
  for (let length = 2; length <= 6; length += 1)
    if ((rest = take(first, length, 3))) add([1, length, 0], rest); // 飞机
  const all = [...found.values()];
  const kept = all.filter(
    (a) =>
      !all.some(
        (b) =>
          b !== a && b[0] <= a[0] && b[1] >= a[1] && b[2] >= a[2] && (b[0] < a[0] || b[1] > a[1] || b[2] > a[2]),
      ),
  );
  memo.set(key, kept);
  return kept;
}

/** 搜索 3..A 的拆牌方案，找总有效剩余牌手数最小的一套（回溯，带步数上限防极端退化）。 */
function bestRemainingHands(basePlays: Play[], run: number[]): number {
  let best = Number.POSITIVE_INFINITY;
  let steps = 0;
  const MAX_STEPS = 4000;
  const current: Play[] = basePlays.slice();

  const dfs = (counts: number[]): void => {
    if (steps >= MAX_STEPS) return;
    const first = counts.findIndex((count) => count > 0);
    if (first < 0) {
      steps += 1;
      const value = evaluatePlays(current);
      if (value < best) best = value;
      return;
    }
    const rank = first + 3;
    const tryTake = (length: number, per: number, type: PlayType): void => {
      if (first + length > RUN_LENGTH) return;
      for (let i = first; i < first + length; i += 1) if (counts[i]! < per) return;
      for (let i = first; i < first + length; i += 1) counts[i]! -= per;
      current.push({ type, rank: rank + length - 1, length });
      dfs(counts);
      current.pop();
      for (let i = first; i < first + length; i += 1) counts[i]! += per;
    };

    // 优先搜组合牌型（飞机、连对、顺子、三张、对子），最后单牌，早找到好解
    for (let len = 6; len >= 2; len -= 1) tryTake(len, 3, 'airplane');
    for (let len = 8; len >= 3; len -= 1) tryTake(len, 2, 'pairStraight');
    for (let len = RUN_LENGTH; len >= 5; len -= 1) tryTake(len, 1, 'straight');
    tryTake(1, 3, 'triple');
    tryTake(1, 2, 'pair');
    tryTake(1, 1, 'single');
  };

  dfs(run.slice());
  return best;
}

/** 最少几手出完（含炸弹、王炸）。 */
export function minimumHands(cards: readonly number[]): number {
  const counts = new Map<number, number>();
  for (const card of cards) counts.set(card, (counts.get(card) ?? 0) + 1);
  const get = (rank: number): number => counts.get(rank) ?? 0;
  let fixed = 0;
  let triples = 0;
  let others = 0;
  if (get(SMALL_JOKER) && get(BIG_JOKER)) {
    fixed += 1;
    counts.delete(SMALL_JOKER);
    counts.delete(BIG_JOKER);
  }
  for (const [rank, count] of [...counts]) {
    if (count === 4) {
      fixed += 1;
      counts.delete(rank);
    }
  }
  for (const rank of [TWO, SMALL_JOKER, BIG_JOKER]) {
    const count = get(rank);
    if (!count) continue;
    fixed += 1;
    if (count === 3) triples += 1;
    else others += 1;
  }
  const run = ranks.filter((rank) => rank >= 3 && rank <= 14).map((rank) => get(rank));
  const options = decompose(run, new Map());
  return (
    fixed +
    Math.min(...options.map(([patterns, three, other]) => patterns - Math.min(three + triples, other + others)))
  );
}

export function scoreHand(cards: readonly number[]): HandScore {
  const counts = new Map<number, number>();
  for (const card of cards) counts.set(card, (counts.get(card) ?? 0) + 1);
  const get = (rank: number): number => counts.get(rank) ?? 0;

  const rocket = get(SMALL_JOKER) > 0 && get(BIG_JOKER) > 0;
  const ordinaryBombs = ranks.filter((rank) => get(rank) === 4);
  const bombs = ordinaryBombs.length + (rocket ? 1 : 0);
  const twos = get(TWO) === 4 ? 0 : get(TWO);

  const basePlays: Play[] = [];
  if (rocket) {
    basePlays.push({ type: 'bomb', rank: BIG_JOKER, length: 1 });
    counts.delete(SMALL_JOKER);
    counts.delete(BIG_JOKER);
  }
  for (const rank of ordinaryBombs) {
    basePlays.push({ type: 'bomb', rank, length: 1 });
    counts.delete(rank);
  }
  for (const rank of [SMALL_JOKER, BIG_JOKER]) {
    if (get(rank)) basePlays.push({ type: 'single', rank, length: 1 });
  }
  const twoCount = get(TWO);
  if (twoCount === 3) basePlays.push({ type: 'triple', rank: TWO, length: 1 });
  else if (twoCount === 2) basePlays.push({ type: 'pair', rank: TWO, length: 1 });
  else if (twoCount === 1) basePlays.push({ type: 'single', rank: TWO, length: 1 });

  const run = ranks.filter((rank) => rank >= 3 && rank <= 14).map((rank) => get(rank));
  const remainingHands = Number(bestRemainingHands(basePlays, run).toFixed(2));
  const hands = minimumHands(cards);
  // 转成正向分数（越高越强）：剩余牌手数 0 对应 10 分，每少 1 手 +2.5 分
  const score = Number((10 - remainingHands * 2.5).toFixed(1));
  const bid = BID_THRESHOLDS.find(([, threshold]) => score >= threshold)?.[0] ?? 0;
  return { score, remainingHands, hands, bombs, rocket, twos, bid };
}
