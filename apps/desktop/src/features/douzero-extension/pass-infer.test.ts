import { expect, it } from 'vitest';

import { gameState } from '../douzero-extension-vendor/game-state';
import { inferredPassContradicted } from './pass-infer';
import { swapGameSides } from './swap-game';

const farmer = [3, 3, 4, 4, 5, 5, 6, 6, 7, 8, 9, 10, 11, 12, 13, 14, 17];
const start = () => gameState.createGame({ landlord: 'up', initialHand: farmer, bottom: [3, 4, 5] });

it('记错了：过牌之后他的新牌稳定出现，才撤销那次过牌', () => {
  const base = gameState.recordPlay(start(), 'up', [6, 7, 8, 9, 10]);
  const passed = gameState.recordPass(gameState.recordPlay(base, 'self', [7, 8, 9, 10, 11]), 'down');
  const pending = [{ id: 1, kind: 'play', seat: 'down', cards: [12, 12], reason: 'out of turn' }];
  expect(inferredPassContradicted({ history: passed.history, pending }, { seat: 'down', length: passed.history.length })).toBe(true);
  expect(inferredPassContradicted({ history: passed.history, pending: [] }, { seat: 'down', length: passed.history.length })).toBe(false);
  expect(inferredPassContradicted({ history: passed.history, pending }, { seat: 'down', length: passed.history.length - 1 })).toBe(false);
  expect(inferredPassContradicted({ history: passed.history, pending }, null)).toBe(false);
  expect(inferredPassContradicted({ history: passed.history, pending: [{ ...pending[0]!, seat: 'self' }] }, { seat: 'down', length: passed.history.length })).toBe(false);
});

it('对调上家下家：历史里的座位互换，按画面推断的地主也互换', () => {
  const game = gameState.recordPlay(start(), 'up', [6, 7, 8, 9, 10]);
  const swapped = swapGameSides(game, true);
  expect(swapped.landlord).toBe('down');
  expect(swapped.history).toEqual([{ seat: 'down', cards: [6, 7, 8, 9, 10] }]);
  expect(swapped.turn).toBe('up');
});

it('亲手点选的地主不动：对调后的历史轮次对不上时，退回只保留开局，重新从画面记', () => {
  const game = gameState.recordPlay(start(), 'up', [6, 7, 8, 9, 10]);
  const swapped = swapGameSides(game, false);
  expect(swapped.landlord).toBe('up');
  expect(swapped.history).toEqual([]);
  expect(swapped.hand).toEqual(game.hand);
  expect(swapped.bottom).toEqual(game.bottom);
});
