/** 棋子、局面与着法的基础类型。棋盘索引约定见 position.ts：0 = a9，89 = i0。 */

export type Color = 'red' | 'black';

/** 帅仕相马车炮兵：k / a / b / n / r / c / p（与 FEN 字母同源）。 */
export type Kind = 'k' | 'a' | 'b' | 'n' | 'r' | 'c' | 'p';

export interface Piece {
  color: Color;
  kind: Kind;
}

/** 90 格棋盘 + 行棋方 + 半回合 / 回合计数（FEN 的字段模型）。 */
export interface Position {
  board: (Piece | null)[];
  side: Color;
  halfmove: number;
  fullmove: number;
}

export interface Move {
  from: number;
  to: number;
}

export const START_FEN = 'rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w - - 0 1';

export const pieceNames: Record<Color, Record<Kind, string>> = {
  red: { k: '帅', a: '仕', b: '相', n: '马', r: '车', c: '炮', p: '兵' },
  black: { k: '将', a: '士', b: '象', n: '马', r: '车', c: '炮', p: '卒' },
};
