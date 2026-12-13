import { gameState } from '../douzero-extension-vendor/game-state';

type Game = ReturnType<typeof gameState.createGame>;

function subtract(source: readonly number[], remove: readonly number[]): number[] | null {
  const rest = [...source];
  for (const rank of remove) {
    const index = rest.indexOf(rank);
    if (index < 0) return null;
    rest.splice(index, 1);
  }
  return rest;
}

/**
 * 按当前画面自动校正牌局，不需要人工「校正」：
 * 1. 轮到的那家画面上已稳定出现的合法一手牌（待确认里的 play）→ 记入牌局；
 * 2. 轮到我时，画面上稳定的手牌比记录里少了几张、且少掉的正好是合法的一手 → 记成我的出牌；
 * 3. 画面上稳定出现的牌不是轮到的那家出的（前面漏看了他的出牌或过牌）：按固定轮次（我→下家→上家→我）\n *    把中间的人记成过牌，再记入这手牌，让牌局追上真实进度；中间有人不能过牌（该他领出）就不推断；\n * 4. 其余待确认项（漏帧、同时出现分不清先后、手牌/底牌对不上）按画面为准直接放过，保留已记的出牌历史。
 *
 * 只用 game-state 已经确认「稳定」的证据（连续多帧一致），不会被单帧误识别带偏；
 * 记不进去（不合法、张数不对）的证据直接丢掉，不改牌局。
 */
export function reconcileWithScreen(game: Game): Game {
  let state = game;
  for (let guard = 0; guard < 8 && !state.over; guard += 1) {
    const turn = state.turn;
    const play = state.pending.find((item) => item.kind === 'play' && item.seat === turn && item.cards.length > 0);
    if (play) {
      try {
        state = gameState.recordPlay(state, turn, play.cards);
        continue;
      } catch {
        // 这手牌不合法：当作识别噪声，下面统一清掉。
      }
    }
    if (turn === 'self') {
      const seen = state.pending.find((item) => item.kind === 'hand' && item.cards.length > 0);
      const played = seen ? subtract(state.hand, seen.cards) : null;
      if (seen && played?.length && seen.cards.length < state.hand.length) {
        try {
          state = gameState.recordPlay(state, 'self', played);
          continue;
        } catch {
          // 少掉的牌不是合法的一手（多半是识别漏牌）：忽略这次手牌差异。
        }
      }
    }
    const caught = catchUp(state);
    if (caught) {
      state = caught;
      continue;
    }
    break;
  }
  return state.pending.length ? gameState.correct(state, {}) : state;
}

/**
 * 稳定出现的牌属于另一家（不是轮到的那家）：把从当前回合到他之间的人记成过牌，再记入他的出牌。
 * 任何一步记不进去（该领出的人不能过牌、他的牌打不过上一手）就整体放弃，返回 null。
 */
function catchUp(state: Game): Game | null {
  for (const item of state.pending) {
    if (item.kind !== 'play' || item.cards.length === 0 || !item.seat || item.seat === state.turn) continue;
    const seat = item.seat as typeof state.turn;
    let next = state;
    try {
      for (let step = 0; step < 2 && next.turn !== seat; step += 1) next = gameState.recordPass(next, next.turn);
      if (next.turn !== seat) continue;
      return gameState.recordPlay(next, seat, item.cards);
    } catch {
      continue;
    }
  }
  return null;
}