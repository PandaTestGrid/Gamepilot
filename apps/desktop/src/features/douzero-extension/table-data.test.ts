import { describe, expect, it } from 'vitest';
import { gameState } from '../douzero-extension-vendor/game-state';
import { tableProps } from './table-data';

const settings = { seatRegions: { self: 'up', up: 'down', down: 'self' } } as const;
const hand = [3, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 17, 3, 5, 6, 7, 8, 9];

function game() {
  return gameState.createGame({ landlord: 'self', initialHand: hand, bottom: [3, 5, 9] });
}

describe('牌桌数据', () => {
  it('没有牌局：只画识别到的内容，出牌区按座位绑定取，没有剩余张数、轮到谁和建议', () => {
    const props = tableProps({
      latest: { hand: [3, 4], bottom: [5, 6, 7], self: [8], up: [9], down: [10] },
      game: null,
      advice: { action: [3] },
      settings,
    });
    expect(props.hand).toEqual([3, 4]);
    expect(props.bottom).toEqual([5, 6, 7]);
    // 绑定：我 ← 上家出牌区，上家 ← 下家出牌区，下家 ← 我的出牌区。
    expect(props.played).toEqual({ self: [9], up: [10], down: [8] });
    expect(props.remaining).toBeNull();
    expect(props.turn).toBeNull();
    expect(props.landlord).toBeNull();
    expect(props.advice).toBeNull();
    expect(props.unseen).toBeNull();
  });

  it('有牌局：手牌、底牌、剩余张数、地主、轮到谁都来自牌局状态；记牌器按点数数出没见过的张数', () => {
    const state = game();
    const props = tableProps({ latest: {}, game: state, advice: null, settings });
    expect(props.hand).toEqual(state.hand);
    expect(props.bottom).toEqual([3, 5, 9]);
    expect(props.landlord).toBe('self');
    expect(props.turn).toBe('self');
    expect(props.remaining).toEqual({ self: 20, up: 17, down: 17 });
    // 3 共 4 张：自己手里 3 张（含底牌里的 3 已在手牌中），没见过的是 1 张；小王大王没见过。
    const total = Object.values(props.unseen!).reduce((sum, count) => sum + count, 0);
    expect(total).toBe(34);
    expect(props.unseen![20]).toBe(1);
    expect(props.unseen![30]).toBe(1);
  });

  it('各家最近一手：取历史里该座位最后一次；不出标成 passed', () => {
    let state = game();
    state = gameState.recordPlay(state, 'self', [3, 3]);
    state = gameState.recordPass(state, 'down');
    state = gameState.recordPlay(state, 'up', [4, 4]);
    const props = tableProps({ latest: {}, game: state, advice: null, settings });
    expect(props.played.self).toEqual([3, 3]);
    expect(props.passed).toEqual({ self: false, up: false, down: true });
    expect(props.played.down).toEqual([]);
    expect(props.played.up).toEqual([4, 4]);
  });

  it('建议只在轮到我方时给出；牌局结束后没有轮到谁', () => {
    const state = game();
    const mine = tableProps({ latest: {}, game: state, advice: { action: [3] }, settings });
    expect(mine.advice).toEqual([3]);
    const played = gameState.recordPlay(state, 'self', [3, 3]);
    const theirs = tableProps({ latest: {}, game: played, advice: { action: [3] }, settings });
    expect(theirs.turn).toBe('down');
    expect(theirs.advice).toBeNull();
    const passAdvice = tableProps({ latest: {}, game: state, advice: { action: [] }, settings });
    expect(passAdvice.advice).toEqual([]);
  });
});
