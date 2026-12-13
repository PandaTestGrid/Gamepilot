/**
 * 送给 Pikafish 之前的局面合法性检查。
 *
 * 引擎遇到不可能出现的局面（将帅照面、非行棋方被将军、棋子数量超限……）会直接崩溃，
 * 前端只看到不透明的「model inference failed」。设备识别难免偶尔认错棋子，所以先在这里拦住，
 * 给出具体原因，也避免把错误局面搬到虚拟棋盘上或据此自动走棋走子。
 */
import { isKingInCheck, kingsPresent } from './moves';
import type { Color, Kind, Position } from './types';

const FILES = 9;
const MAX_COUNT: Record<Kind, number> = { k: 1, a: 2, b: 2, n: 2, r: 2, c: 2, p: 5 };

/** 红方视角的(列, 行)：行 0 是红方底线。黑方镜像。 */
const ADVISOR = new Set(['3,0', '5,0', '4,1', '3,2', '5,2']);
const BISHOP = new Set(['2,0', '6,0', '0,2', '4,2', '8,2', '2,4', '6,4']);

function relative(index: number, color: Color): { file: number; rank: number } {
  const file = index % FILES;
  const rank = 9 - Math.floor(index / FILES);
  return { file, rank: color === 'red' ? rank : 9 - rank };
}

/** 局面不合法时返回原因，合法返回 null。 */
export function positionProblem(position: Position): string | null {
  if (!kingsPresent(position)) return '缺少将帅';
  const counts: Record<Color, Record<Kind, number>> = {
    red: { k: 0, a: 0, b: 0, n: 0, r: 0, c: 0, p: 0 },
    black: { k: 0, a: 0, b: 0, n: 0, r: 0, c: 0, p: 0 },
  };
  for (let index = 0; index < position.board.length; index += 1) {
    const piece = position.board[index];
    if (!piece) continue;
    counts[piece.color][piece.kind] += 1;
    const { file, rank } = relative(index, piece.color);
    const key = `${file},${rank}`;
    if (piece.kind === 'k' && !(file >= 3 && file <= 5 && rank <= 2)) return '将帅不在九宫内';
    if (piece.kind === 'a' && !ADVISOR.has(key)) return '仕士位置不合法';
    if (piece.kind === 'b' && !BISHOP.has(key)) return '相象位置不合法';
    if (piece.kind === 'p' && (rank < 3 || (rank <= 4 && file % 2 === 1))) return '兵卒位置不合法';
  }
  for (const color of ['red', 'black'] as const) {
    for (const kind of Object.keys(MAX_COUNT) as Kind[]) {
      if (counts[color][kind] > MAX_COUNT[kind]) return '棋子数量超出规则';
    }
  }
  const waiting: Color = position.side === 'red' ? 'black' : 'red';
  if (isKingInCheck(position, waiting)) return '非行棋方被将军或将帅照面';
  return null;
}
