import { gameState } from '../douzero-extension-vendor/game-state';
import type { GameState } from '../douzero-extension-vendor/game-state';
import type { Seat } from './sdk';

const swap = (seat: Seat): Seat => (seat === 'up' ? 'down' : seat === 'down' ? 'up' : seat);

/**
 * 上家 / 下家的出牌区绑定对调后，已经记下的牌局跟着对调：出牌历史里的上家、下家互换；
 * 地主如果是按画面推断出来的也互换（用户亲手点选的地主不动）。
 * 对调后的历史不合轮次（座位顺序固定为 我→下家→上家）时保留开局（手牌、底牌、地主）、丢掉历史，从当前画面重新开始记。
 */
export function swapGameSides(game: GameState, swapLandlord: boolean): GameState {
  const landlord = swapLandlord ? swap(game.landlord) : game.landlord;
  try {
    return gameState.correct(game, {
      landlord,
      history: game.history.map((event) => ({ seat: swap(event.seat), cards: event.cards })),
    });
  } catch {
    return gameState.correct(game, { landlord, history: [] });
  }
}
