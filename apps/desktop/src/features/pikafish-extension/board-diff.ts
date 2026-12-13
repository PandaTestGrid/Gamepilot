/** 识别结果的比较：棋盘是否一样、根据前后两次识别推断轮到谁走。纯函数。 */
import type { Color, Piece } from './types';

export interface Recognition {
  board: (Piece | null)[];
  scores: number[];
  /** 值得用户核对的格子（模型识别时恒为空）。 */
  unsure: number[];
}

export function pieceCode(piece: Piece): string {
  return piece.color === 'red' ? piece.kind.toUpperCase() : piece.kind;
}

/** 前后两次识别只多出一个落子的棋子时，轮到它的对手；推断不出就用 `fallback`。 */
export function inferSideToMove(
  previous: readonly (Piece | null)[] | null,
  next: readonly (Piece | null)[],
  fallback: Color,
): Color {
  if (!previous) return fallback;
  const arrived: Piece[] = [];
  for (let index = 0; index < next.length; index += 1) {
    const now = next[index];
    const before = previous[index];
    if (now && (!before || pieceCode(before) !== pieceCode(now))) arrived.push(now);
  }
  if (arrived.length !== 1) return fallback;
  return arrived[0]!.color === 'red' ? 'black' : 'red';
}

export function samePlacement(left: readonly (Piece | null)[], right: readonly (Piece | null)[]): boolean {
  if (left.length !== right.length) return false;
  return left.every((piece, index) => {
    const other = right[index] ?? null;
    return piece === null ? other === null : other !== null && pieceCode(piece) === pieceCode(other);
  });
}
