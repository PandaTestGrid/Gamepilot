import { expect, it } from 'vitest';

import { gameState } from '../douzero-extension-vendor/game-state';
import { catchUpToClock, clockSeat } from './clock-turn';

const farmer = [3, 3, 4, 4, 5, 5, 6, 6, 7, 8, 9, 10, 11, 12, 13, 14, 17];
const start = () => gameState.createGame({ landlord: 'up', initialHand: farmer, bottom: [3, 4, 5] });
const afterMine = () => {
  const game = gameState.recordPlay(start(), 'up', [6, 7, 8, 9, 10]);
  return gameState.recordPlay(game, 'self', [7, 8, 9, 10, 11]);
};
const bind = { self: 'self', up: 'up', down: 'down' } as const;
const box = (x: number) => ({ x, y: 0.2, width: 0.2, height: 0.3 });

it('闹钟在我这边就是我；左右按上家/下家出牌区框的位置，再按座位绑定换算', () => {
  expect(clockSeat('self', {}, bind)).toBe('self');
  expect(clockSeat('left', {}, bind)).toBe('up');
  expect(clockSeat('right', {}, bind)).toBe('down');
  // 用户把「上家出牌」画在右边、「下家出牌」画在左边
  const regions = { up: box(0.55), down: box(0.15) };
  expect(clockSeat('right', regions, bind)).toBe('up');
  expect(clockSeat('left', regions, bind)).toBe('down');
  // 只画了一个框：看它在画面哪一半
  expect(clockSeat('right', { up: box(0.6) }, bind)).toBe('up');
  expect(clockSeat('left', { up: box(0.6) }, bind)).toBe('down');
  // 座位绑定对调后跟着换
  expect(clockSeat('left', {}, { self: 'self', up: 'down', down: 'up' })).toBe('down');
});

it('闹钟已经到了别人身上：中间没出牌的人记成不要', () => {
  const game = afterMine();
  expect(game.turn).toBe('down');
  const toSelf = catchUpToClock(game, 'self', {});
  expect(toSelf?.history.slice(-2)).toEqual([
    { seat: 'down', cards: [] },
    { seat: 'up', cards: [] },
  ]);
  expect(toSelf?.turn).toBe('self');
  const toUp = catchUpToClock(game, 'up', { down: [] });
  expect(toUp?.history.slice(-1)).toEqual([{ seat: 'down', cards: [] }]);
  expect(toUp?.turn).toBe('up');
});

it('中间的人出牌区有还没记进牌局的新牌、该他领出或牌局有待处理项时不推断', () => {
  const game = afterMine();
  expect(catchUpToClock(game, 'up', { down: [12] })).toBeNull();
  expect(catchUpToClock(game, 'down', {})).toBeNull();
  // 他出牌区还是上一手的旧牌：当作没有新牌
  let singles = gameState.recordPlay(start(), 'up', [9]);
  singles = gameState.recordPlay(singles, 'self', [10]);
  singles = gameState.recordPlay(singles, 'down', [11]);
  singles = gameState.recordPlay(singles, 'up', [12]);
  singles = gameState.recordPlay(singles, 'self', [13]);
  expect(singles.turn).toBe('down');
  expect(catchUpToClock(singles, 'up', { down: [11] })?.turn).toBe('up');
  expect(catchUpToClock(singles, 'up', { down: [14] })).toBeNull();
  // 该他领出：两家都不要之后回到我，我是自由出牌，不能再记「我不要」去追别人
  const free = gameState.recordPass(gameState.recordPass(game, 'down'), 'up');
  expect(catchUpToClock(free, 'down', {})).toBeNull();
  expect(catchUpToClock({ ...game, pending: [{ id: 1, kind: 'play', cards: [3], reason: '' }] }, 'self', {})).toBeNull();
});

it('中间有我：画面上我的手牌和记录一致才记「我不要」，否则不推断', () => {
  const mine = gameState.recordPlay(start(), 'up', [6, 7, 8, 9, 10]);
  expect(mine.turn).toBe('self');
  expect(catchUpToClock(mine, 'down', {})).toBeNull();
  expect(catchUpToClock(mine, 'down', { hand: farmer.slice(1) })).toBeNull();
  const passed = catchUpToClock(mine, 'down', { hand: farmer });
  expect(passed?.history.slice(-1)).toEqual([{ seat: 'self', cards: [] }]);
  expect(passed?.turn).toBe('down');
});
