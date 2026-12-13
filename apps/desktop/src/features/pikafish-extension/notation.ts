/**
 * 中文记谱：棋子名 + 起点纵线 + 进/退/平 + 目标纵线或步数。
 * 红方纵线从右往左数一至九（file i = 一），黑方从左往右数 1..9（file a = 1）；
 * 同一纵线有两枚同色同种子时，用「前 / 中 / 后」代替起点纵线。
 */
import { isLegal } from './moves';
import { pieceNames, type Color, type Kind, type Move, type Piece, type Position } from './types';

const FILES = 9;
const RANKS = 10;
const SQUARES = 90;

const RED_DIGITS = ['一', '二', '三', '四', '五', '六', '七', '八', '九'] as const;
const BLACK_DIGITS = ['1', '2', '3', '4', '5', '6', '7', '8', '9'] as const;

function fileOf(index: number): number {
  return index % FILES;
}

function rankOf(index: number): number {
  return RANKS - 1 - Math.floor(index / FILES);
}

function digit(color: Color, value: number): string {
  const table = color === 'red' ? RED_DIGITS : BLACK_DIGITS;
  const text = table[value - 1];
  if (!text) throw new Error(`记谱数字越界：${value}`);
  return text;
}

/** 该纵线在记谱里的序号。 */
function fileLabel(color: Color, file: number): string {
  return digit(color, color === 'red' ? 9 - file : file + 1);
}

/** 同一纵线上的同色同种子，按「前 → 后」排序。 */
function sameFileIndices(position: Position, piece: Piece, file: number): number[] {
  const indices: number[] = [];
  for (let index = 0; index < SQUARES; index += 1) {
    const other = position.board[index];
    if (!other || other.color !== piece.color || other.kind !== piece.kind) continue;
    if (fileOf(index) !== file) continue;
    indices.push(index);
  }
  // 靠近对方底线的那枚是「前」：红方 rank 越大越靠前，黑方相反。
  const toward = piece.color === 'red' ? -1 : 1;
  return indices.sort((left, right) => toward * (rankOf(left) - rankOf(right)));
}

function orderLabel(color: Color, order: number, total: number): string {
  if (total === 2) return order === 0 ? '前' : '后';
  if (order === 0) return '前';
  if (order === total - 1) return '后';
  if (total === 3) return '中';
  return digit(color, order + 1);
}

/** 着法是否用目标纵线记：仕、相、马写落点纵线，车炮兵帅写进退步数。 */
function recordsTargetFile(kind: Kind): boolean {
  return kind === 'a' || kind === 'b' || kind === 'n';
}

export function moveToChinese(position: Position, move: Move): string {
  if (!isLegal(position, move)) throw new Error(`非法走法：${move.from}->${move.to}`);
  const piece = position.board[move.from] ?? null;
  if (!piece) throw new Error(`非法走法：${move.from}->${move.to}`);

  const name = pieceNames[piece.color][piece.kind];
  const fromRank = rankOf(move.from);
  const toRank = rankOf(move.to);
  const files = sameFileIndices(position, piece, fileOf(move.from));
  const label =
    files.length > 1
      ? `${orderLabel(piece.color, files.indexOf(move.from), files.length)}${name}`
      : `${name}${fileLabel(piece.color, fileOf(move.from))}`;

  if (toRank === fromRank) return `${label}平${fileLabel(piece.color, fileOf(move.to))}`;
  const advancing = piece.color === 'red' ? toRank > fromRank : toRank < fromRank;
  const action = advancing ? '进' : '退';
  const target = recordsTargetFile(piece.kind)
    ? fileLabel(piece.color, fileOf(move.to))
    : digit(piece.color, Math.abs(toRank - fromRank));
  return `${label}${action}${target}`;
}
