import { describe, expect, it } from 'vitest';
import { gameState } from '../douzero-extension-vendor/game-state';
import {
  expectedAfter,
  handCount,
  iou,
  landing,
  planCardTaps,
  snapshot,
  stateKey,
  tableKey,
} from './autoplay-plan';
import type { Detection, RegionId } from './sdk';

function card(label: string, x: number, over: Partial<Detection> = {}): Detection {
  return {
    label,
    confidence: 0.95,
    box: { x, y: 0.8, width: 0.04, height: 0.1 },
    regionId: 'hand',
    ...over,
  };
}

const centerOf = (x: number): { x: number; y: number } => ({ x: Math.round((x + 0.02) * 1e6) / 1e6, y: 0.85 });

const round = (value: number): number => Math.round(value * 1e6) / 1e6;
/** planCardTaps，坐标取 6 位小数避免浮点误差。 */
function planOf(...args: Parameters<typeof planCardTaps>): ReturnType<typeof planCardTaps> {
  const result = planCardTaps(...args);
  return result.ok ? { ok: true, taps: result.taps.map((p) => ({ x: round(p.x), y: round(p.y) })) } : result;
}

describe('planCardTaps', () => {
  it('不出：没有要点的牌', () => {
    expect(planOf([card('3', 0.1)], [])).toEqual({ ok: true, taps: [] });
  });

  it('点框中心，按从左到右排序', () => {
    const detections = [card('K', 0.5), card('3', 0.1), card('A', 0.3)];
    expect(planOf(detections, [13, 3])).toEqual({ ok: true, taps: [centerOf(0.1), centerOf(0.5)] });
  });

  it('重复点数：两张 3 选两个不同的框', () => {
    const detections = [card('3', 0.1), card('3', 0.2), card('3', 0.3), card('5', 0.4)];
    const plan = planOf(detections, [3, 3]);
    expect(plan).toEqual({ ok: true, taps: [centerOf(0.1), centerOf(0.2)] });
  });

  it('同一张牌被重复命中：按 IoU 去重，只留一个', () => {
    const detections = [card('3', 0.1), card('3', 0.102, { confidence: 0.99 })];
    expect(planOf(detections, [3])).toEqual({ ok: true, taps: [{ x: 0.122, y: 0.85 }] });
    // 去重之后只剩一张，要两张就不够。
    const plan = planOf(detections, [3, 3]);
    expect(plan.ok).toBe(false);
  });

  it('某个点数张数不够：失败并说明哪张', () => {
    const plan = planOf([card('3', 0.1)], [3, 3]);
    expect(plan).toEqual({ ok: false, reason: '手牌里找不到足够的 3' });
    expect(planOf([card('3', 0.1)], [20])).toEqual({ ok: false, reason: '手牌里找不到足够的 小王' });
  });

  it('只看指定区域，其它区域的牌不算', () => {
    const detections = [card('3', 0.1, { regionId: 'self' }), card('3', 0.2)];
    expect(planOf(detections, [3])).toEqual({ ok: true, taps: [centerOf(0.2)] });
    expect(planOf(detections, [3], 'self')).toEqual({ ok: true, taps: [centerOf(0.1)] });
  });

  it('选中的框与别的点数的框几乎重合：分不清，失败', () => {
    const plan = planOf([card('3', 0.1), card('4', 0.101)], [3]);
    expect(plan.ok).toBe(false);
    if (!plan.ok) expect(plan.reason).toContain('重叠');
  });

  it('扇形叠牌：相邻牌框只有一点点重叠不影响', () => {
    const detections = [card('3', 0.1), card('4', 0.13), card('5', 0.16)];
    expect(planOf(detections, [3, 4, 5]).ok).toBe(true);
  });

  it('像素框配合画面尺寸换算成归一化；不带尺寸的像素框（中心超出 0..1）被忽略', () => {
    const pixel = [{ ...card('7', 0), box: { x: 400, y: 1600, width: 80, height: 160 } }];
    expect(planOf(pixel, [7], 'hand', { width: 1000, height: 2000 })).toEqual({
      ok: true,
      taps: [{ x: 0.44, y: 0.84 }],
    });
    expect(planOf(pixel, [7]).ok).toBe(false);
  });

  it('无效框、未知标签和没有检测都当作找不到', () => {
    const bad = [card('3', 0.1, { box: { x: 0.1, y: 0.1, width: 0, height: 0.1 } }), card('??', 0.3)];
    expect(planOf(bad, [3]).ok).toBe(false);
    expect(planOf(undefined, [3]).ok).toBe(false);
  });
});

describe('iou', () => {
  it('不相交为 0，相同为 1', () => {
    const a = { x: 0, y: 0, width: 0.1, height: 0.1 };
    expect(iou(a, { x: 0.5, y: 0.5, width: 0.1, height: 0.1 })).toBe(0);
    expect(iou(a, a)).toBe(1);
  });
});

describe('hand helpers', () => {
  it('handCount / expectedAfter', () => {
    expect(handCount({ hand: [3, 4] })).toBe(2);
    expect(handCount({})).toBeNull();
    expect(handCount(undefined)).toBeNull();
    expect(expectedAfter(17, 2)).toBe(15);
    expect(expectedAfter(null, 2)).toBeNull();
  });
});

function farmerGame(): ReturnType<typeof gameState.createGame> {
  // 地主在下家：下家先出，然后上家，然后我。
  return gameState.createGame({
    landlord: 'down',
    initialHand: [3, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 14, 17, 17, 20],
    bottom: [3, 4, 5],
  });
}

describe('state keys and landing', () => {
  it('stateKey 随回合/手牌/历史/待确认变化，同一状态稳定（frameId 不影响）', () => {
    const game = farmerGame();
    const same = { ...game, frameId: 99, timestamp: 5 };
    expect(stateKey(same)).toBe(stateKey(game));
    const next = gameState.recordPlay(game, 'down', [5]);
    expect(stateKey(next)).not.toBe(stateKey(game));
    expect(stateKey({ ...game, pending: [{ id: 1, kind: 'hand', cards: [], reason: '' }] })).not.toBe(
      stateKey(game),
    );
    expect(tableKey(game)).not.toContain('undefined');
  });

  function myTurn(): ReturnType<typeof gameState.createGame> {
    return gameState.recordPlay(gameState.recordPlay(farmerGame(), 'down', [5]), 'up', [6]);
  }

  it('landing：手牌张数减少 / 自己的出牌入历史 / 不再是我方回合 → landed', () => {
    const game = myTurn();
    expect(game.turn).toBe('self');
    const latest: Partial<Record<RegionId, number[]>> = { hand: game.hand.slice() };
    const before = snapshot(latest, game);
    expect(landing(before, [7], latest, game)).toBeNull();
    expect(landing(before, [7], { hand: game.hand.slice(1) }, game)).toBe('landed');
    const played = gameState.recordPlay(game, 'self', [7]);
    expect(landing(before, [7], latest, played)).toBe('landed');
    // 不出入了历史也算（没有手牌变化）。
    const passed = gameState.recordPass(game, 'self');
    expect(landing(before, [], latest, passed)).toBe('landed');
  });

  it('landing：只少一张不够多张的计划；牌桌变了但不是我们出的 → changed', () => {
    const game = myTurn();
    const latest = { hand: game.hand.slice() };
    const before = snapshot(latest, game);
    expect(landing(before, [7, 8], { hand: game.hand.slice(1) }, game)).toBeNull();
    const changed = gameState.correct(game, { history: game.history.slice(0, 1) });
    expect(changed.turn).toBe('up');
    expect(landing(before, [7], latest, changed)).toBe('landed');
    const other = { ...game, hand: game.hand.slice(0, -1).concat(17) };
    expect(landing(before, [], latest, other)).toBe('changed');
  });
});
