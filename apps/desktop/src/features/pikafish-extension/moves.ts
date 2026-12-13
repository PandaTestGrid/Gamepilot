/**
 * 着法生成与合法性：车/炮滑行（炮吃子必须隔炮架）、蹩马腿、塞象眼且不过河、
 * 仕帅限九宫、兵过河前后走法差异、将帅照面与自将过滤。
 */
import { moveToUci } from './position';
import type { Color, Move, Piece, Position } from './types';

const FILES = 9;
const RANKS = 10;
const SQUARES = 90;

const ORTHOGONAL: readonly (readonly [number, number])[] = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];
const DIAGONAL: readonly (readonly [number, number])[] = [
  [1, 1],
  [1, -1],
  [-1, 1],
  [-1, -1],
];
const KNIGHT_STEPS: readonly (readonly [number, number])[] = [
  [2, 1],
  [2, -1],
  [-2, 1],
  [-2, -1],
  [1, 2],
  [1, -2],
  [-1, 2],
  [-1, -2],
];

function fileOf(index: number): number {
  return index % FILES;
}

function rankOf(index: number): number {
  return RANKS - 1 - Math.floor(index / FILES);
}

function at(position: Position, index: number): Piece | null {
  return position.board[index] ?? null;
}

/** 从 (rank, file) 偏移一格；越界返回 null。 */
function offset(rank: number, file: number, deltaRank: number, deltaFile: number): number | null {
  const nextRank = rank + deltaRank;
  const nextFile = file + deltaFile;
  if (nextRank < 0 || nextRank >= RANKS || nextFile < 0 || nextFile >= FILES) return null;
  return (RANKS - 1 - nextRank) * FILES + nextFile;
}

function inPalace(color: Color, index: number): boolean {
  const file = fileOf(index);
  if (file < 3 || file > 5) return false;
  return color === 'red' ? rankOf(index) <= 2 : rankOf(index) >= 7;
}

/** 过河：红方进入 rank ≥ 5 的半场，黑方进入 rank ≤ 4 的半场。 */
function crossedRiver(color: Color, index: number): boolean {
  return color === 'red' ? rankOf(index) >= 5 : rankOf(index) <= 4;
}

/** 该子的全部伪合法着法：只管走子规则，不管走完是否自将。 */
function pseudoMoves(position: Position, from: number): Move[] {
  const piece = at(position, from);
  if (!piece) return [];
  const rank = rankOf(from);
  const file = fileOf(from);
  const moves: Move[] = [];
  const add = (to: number | null): void => {
    if (to === null) return;
    const target = at(position, to);
    if (target && target.color === piece.color) return;
    moves.push({ from, to });
  };

  if (piece.kind === 'k' || piece.kind === 'a') {
    for (const [deltaRank, deltaFile] of piece.kind === 'k' ? ORTHOGONAL : DIAGONAL) {
      const to = offset(rank, file, deltaRank, deltaFile);
      if (to !== null && inPalace(piece.color, to)) add(to);
    }
    return moves;
  }

  if (piece.kind === 'b') {
    for (const [deltaRank, deltaFile] of DIAGONAL) {
      const eye = offset(rank, file, deltaRank, deltaFile);
      const to = offset(rank, file, deltaRank * 2, deltaFile * 2);
      if (eye === null || to === null) continue;
      if (at(position, eye)) continue;
      if (crossedRiver(piece.color, to)) continue;
      add(to);
    }
    return moves;
  }

  if (piece.kind === 'n') {
    for (const [deltaRank, deltaFile] of KNIGHT_STEPS) {
      const leg = offset(rank, file, Math.trunc(deltaRank / 2), Math.trunc(deltaFile / 2));
      const to = offset(rank, file, deltaRank, deltaFile);
      if (leg === null || to === null) continue;
      if (at(position, leg)) continue;
      add(to);
    }
    return moves;
  }

  if (piece.kind === 'p') {
    const forward = piece.color === 'red' ? 1 : -1;
    add(offset(rank, file, forward, 0));
    if (crossedRiver(piece.color, from)) {
      add(offset(rank, file, 0, 1));
      add(offset(rank, file, 0, -1));
    }
    return moves;
  }

  for (const [deltaRank, deltaFile] of ORTHOGONAL) {
    let current = offset(rank, file, deltaRank, deltaFile);
    let screen = false;
    while (current !== null) {
      const target = at(position, current);
      if (piece.kind === 'r') {
        if (!target) {
          moves.push({ from, to: current });
        } else {
          if (target.color !== piece.color) moves.push({ from, to: current });
          break;
        }
      } else if (!screen) {
        // 炮：第一个子当炮架，不落子；炮架之前的空格都能走。
        if (!target) moves.push({ from, to: current });
        else screen = true;
      } else if (target) {
        if (target.color !== piece.color) moves.push({ from, to: current });
        break;
      }
      current = offset(rankOf(current), fileOf(current), deltaRank, deltaFile);
    }
  }
  return moves;
}

function findKing(position: Position, side: Color): number | null {
  for (let index = 0; index < SQUARES; index += 1) {
    const piece = at(position, index);
    if (piece && piece.color === side && piece.kind === 'k') return index;
  }
  return null;
}

function kingCount(position: Position, side: Color): number {
  let count = 0;
  for (let index = 0; index < SQUARES; index += 1) {
    const piece = at(position, index);
    if (piece && piece.color === side && piece.kind === 'k') count += 1;
  }
  return count;
}

/** 将帅照面：同一纵线且中间无子。 */
function kingsFaceEachOther(position: Position): boolean {
  const red = findKing(position, 'red');
  const black = findKing(position, 'black');
  if (red === null || black === null) return false;
  if (fileOf(red) !== fileOf(black)) return false;
  const file = fileOf(red);
  const low = Math.min(rankOf(red), rankOf(black));
  const high = Math.max(rankOf(red), rankOf(black));
  for (let rank = low + 1; rank < high; rank += 1) {
    if (at(position, (RANKS - 1 - rank) * FILES + file)) return false;
  }
  return true;
}

function boardAfter(position: Position, move: Move): (Piece | null)[] {
  const board = position.board.slice();
  board[move.to] = board[move.from] ?? null;
  board[move.from] = null;
  return board;
}

function leavesKingInCheck(position: Position, move: Move): boolean {
  const next: Position = { ...position, board: boardAfter(position, move) };
  return isKingInCheck(next, position.side);
}

/** 某一格棋子的合法着法；不是行棋方的棋子返回空数组。 */
export function legalMoves(position: Position, from: number): Move[] {
  if (!Number.isInteger(from) || from < 0 || from >= SQUARES) return [];
  const piece = at(position, from);
  if (!piece || piece.color !== position.side) return [];
  return pseudoMoves(position, from).filter((move) => !leavesKingInCheck(position, move));
}

export function allLegalMoves(position: Position): Move[] {
  const moves: Move[] = [];
  for (let index = 0; index < SQUARES; index += 1) moves.push(...legalMoves(position, index));
  return moves;
}

export function isLegal(position: Position, move: Move): boolean {
  return legalMoves(position, move.from).some((candidate) => candidate.to === move.to);
}

/** 该方是否被将军（含将帅照面）；缺帅返回 false。 */
export function isKingInCheck(position: Position, side: Color): boolean {
  const king = findKing(position, side);
  if (king === null) return false;
  if (kingsFaceEachOther(position)) return true;
  const enemy: Color = side === 'red' ? 'black' : 'red';
  for (let index = 0; index < SQUARES; index += 1) {
    const piece = at(position, index);
    if (!piece || piece.color !== enemy) continue;
    if (pseudoMoves(position, index).some((move) => move.to === king)) return true;
  }
  return false;
}

/** 恰好一枚帅和一枚将：Pikafish 只接受这种局面。 */
export function kingsPresent(position: Position): boolean {
  return kingCount(position, 'red') === 1 && kingCount(position, 'black') === 1;
}

function moveLabel(move: Move): string {
  try {
    return moveToUci(move);
  } catch {
    return `${move.from}->${move.to}`;
  }
}

export function applyMove(position: Position, move: Move): Position {
  if (!isLegal(position, move)) throw new Error(`非法走法：${moveLabel(move)}`);
  const captured = at(position, move.to);
  return {
    board: boardAfter(position, move),
    side: position.side === 'red' ? 'black' : 'red',
    halfmove: captured ? 0 : position.halfmove + 1,
    fullmove: position.side === 'black' ? position.fullmove + 1 : position.fullmove,
  };
}
