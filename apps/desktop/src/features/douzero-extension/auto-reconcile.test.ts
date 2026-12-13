import { expect, it } from 'vitest';

import { gameState } from '../douzero-extension-vendor/game-state';
import { reconcileWithScreen } from './auto-reconcile';

type Frame = Parameters<typeof gameState.observe>[1];
const farmer = () =>
  gameState.createGame({
    landlord: 'up',
    initialHand: [3, 3, 4, 4, 5, 5, 6, 6, 7, 8, 9, 10, 11, 12, 13, 14, 17],
    bottom: [3, 20, 30],
  });
const landlord = () =>
  gameState.createGame({
    landlord: 'self',
    initialHand: [3, 3, 4, 4, 5, 5, 6, 6, 7, 8, 9, 10, 11, 12, 13, 14, 17, 17, 20, 30],
    bottom: [3, 20, 30],
  });
function feed(game: ReturnType<typeof farmer>, frames: Frame[]) {
  return frames.reduce((state, frame) => gameState.observe(state, frame), game);
}

it('前面有待确认项（漏帧）挡住了记录时，轮到那家稳定出现的合法一手牌自动记入，并清掉提示', () => {
  const frames: Frame[] = [
    { frameId: 1, timestamp: 0, regions: { up: [] } },
    { frameId: 2, timestamp: 5000, regions: { up: [] } }, // 漏帧：产生 gap 待确认
    ...[3, 4, 5].map((id) => ({ frameId: id, timestamp: 5000 + id * 100, regions: { up: [6, 7, 8, 9, 10] } })),
  ];
  const blocked = feed(farmer(), frames);
  expect(blocked.history).toEqual([]);
  expect(blocked.pending.length).toBeGreaterThan(0);
  const next = reconcileWithScreen(blocked);
  expect(next.history).toEqual([{ seat: 'up', cards: [6, 7, 8, 9, 10] }]);
  expect(next.pending).toEqual([]);
  expect(next.turn).toBe('self');
});

it('轮到我时，画面上稳定的手牌少了合法的一手：记成我的出牌', () => {
  const shown = [3, 3, 4, 4, 5, 5, 6, 6, 7, 8, 9, 10, 11, 12, 13, 14, 17, 17, 20, 30].filter((_, index) => index > 1);
  const frames: Frame[] = [1, 2, 3].map((id) => ({ frameId: id, timestamp: id * 100, regions: { hand: shown } }));
  const mismatch = feed(landlord(), frames);
  expect(mismatch.pending.map((item) => item.kind)).toEqual(['hand']);
  const next = reconcileWithScreen(mismatch);
  expect(next.history).toEqual([{ seat: 'self', cards: [3, 3] }]);
  expect(next.pending).toEqual([]);
  expect(next.turn).toBe('down');
});

it('手牌里出现了记录里没有的牌（认错）：忽略差异、保留历史、清掉提示', () => {
  // 把大王认成了第二张 A：这不是「少了几张」，而是多出一张手里没有的牌。
  const wrong = [3, 3, 4, 4, 5, 5, 6, 6, 7, 8, 9, 10, 11, 12, 13, 14, 17, 17, 20, 14];
  const frames: Frame[] = [1, 2, 3].map((id) => ({ frameId: id, timestamp: id * 100, regions: { hand: wrong } }));
  const mismatch = feed(landlord(), frames);
  expect(mismatch.pending.map((item) => item.kind)).toEqual(['hand']);
  const next = reconcileWithScreen(mismatch);
  expect(next.history).toEqual([]);
  expect(next.pending).toEqual([]);
});

it('没有待确认项时原样返回', () => {
  const game = farmer();
  expect(reconcileWithScreen(game)).toBe(game);
});

it('前面漏看了对手的过牌：他之后的人先出了牌，把中间的人补记成过牌，让牌局追上真实进度', () => {
  const afterMine = gameState.recordPlay(landlord(), 'self', [3]);
  expect(afterMine.turn).toBe('down');
  const frames: Frame[] = [1, 2, 3].map((id) => ({ frameId: id, timestamp: id * 100, regions: { up: [14] } }));
  const blocked = feed(afterMine, frames);
  expect(blocked.history).toEqual([{ seat: 'self', cards: [3] }]);
  expect(blocked.pending.some((item) => item.kind === 'play' && item.seat === 'up')).toBe(true);
  const next = reconcileWithScreen(blocked);
  expect(next.history).toEqual([
    { seat: 'self', cards: [3] },
    { seat: 'down', cards: [] },
    { seat: 'up', cards: [14] },
  ]);
  expect(next.turn).toBe('self');
  expect(next.pending).toEqual([]);
});

it('中间的人该领出、不能过牌时不推断，也不改牌局', () => {
  // 上家是地主，该他领出；画面上却先出现了下家的牌
  const frames: Frame[] = [1, 2, 3].map((id) => ({ frameId: id, timestamp: id * 100, regions: { down: [5] } }));
  const blocked = feed(farmer(), frames);
  const next = reconcileWithScreen(blocked);
  expect(next.history).toEqual([]);
  expect(next.turn).toBe('up');
  expect(next.pending).toEqual([]);
});