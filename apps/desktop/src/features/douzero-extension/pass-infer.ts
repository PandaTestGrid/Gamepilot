/**
 * 补记「不要」被推翻时的撤销：闹钟让牌局追上进度时，中间没出牌的人被记成不要；
 * 如果随后他的出牌区又稳定出现了新牌，说明记错了，撤销那次不要并把他的牌记进去。
 * 纯函数；状态与副作用在 use-assistant.ts。没有任何按时间猜「不要」的逻辑：是不是不要只看闹钟。
 */
import { gameState, type GameState } from '../douzero-extension-vendor/game-state';
/**
 * 刚补记「他不要」之后，他的出牌区又稳定出现了新牌（game-state 把它放进待处理）：说明记错了，
 * 需要撤销那次过牌。只在那次过牌之后没有别的记录时才撤销。
 */
export function inferredPassContradicted(
  game: Pick<GameState, 'history' | 'pending'>,
  inferred: { seat: string; length: number } | null,
): boolean {
  if (!inferred || game.history.length !== inferred.length) return false;
  const last = game.history[game.history.length - 1];
  if (!last || last.seat !== inferred.seat || last.cards.length !== 0) return false;
  return game.pending.some((item) => item.kind === 'play' && item.seat === inferred.seat && item.cards.length > 0);
}

/**
 * 撤销推断错的「不要」，并把他其实出了的那手牌记进去（game-state 已经把这手牌当成「出现过」，
 * 撤销后不会再主动提示，所以要在这里直接记）。那手牌记不进去（不合法）就只撤销。
 */
export function revertInferredPass(game: GameState, inferred: { seat: string }): GameState {
  const play = game.pending.find((item) => item.kind === 'play' && item.seat === inferred.seat && item.cards.length > 0);
  const undone = gameState.undo(game);
  if (!play) return undone;
  try {
    return gameState.recordPlay(undone, undone.turn, play.cards);
  } catch {
    return undone;
  }
}