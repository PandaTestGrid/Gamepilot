/**
 * 局面编解码：FEN 解析 / 输出、格子编号与 UCI 坐标互换。
 *
 * 索引约定：index = (9 - rank) * 9 + file，file 0..8 = a..i，rank 0..9。
 * 所以 0 = a9（黑方底线左角）、89 = i0（红方底线右角）。
 */
import { START_FEN, type Color, type Kind, type Move, type Piece, type Position } from './types';

const BOARD_FILES = 9;
const BOARD_RANKS = 10;
const BOARD_SQUARES = 90;
const FILE_LETTERS = 'abcdefghi';

const KIND_LETTERS: Readonly<Record<Kind, string>> = {
  k: 'K',
  a: 'A',
  b: 'B',
  n: 'N',
  r: 'R',
  c: 'C',
  p: 'P',
};

const LETTER_KINDS: Readonly<Record<string, Kind>> = {
  K: 'k',
  A: 'a',
  B: 'b',
  N: 'n',
  R: 'r',
  C: 'c',
  P: 'p',
};

/** FEN 字母 → 棋子：大写红、小写黑。 */
function decodeLetter(letter: string): Piece | null {
  const upper = letter.toUpperCase();
  const kind = LETTER_KINDS[upper];
  if (!kind) return null;
  return { color: letter === upper ? 'red' : 'black', kind };
}

function encodeLetter(piece: Piece): string {
  const letter = KIND_LETTERS[piece.kind];
  return piece.color === 'red' ? letter : letter.toLowerCase();
}

function parseCounter(text: string | undefined, label: string): number {
  if (text === undefined || !/^\d+$/.test(text)) throw new Error(`FEN ${label}必须是非负整数`);
  return Number(text);
}

function countKings(board: (Piece | null)[], color: Color): number {
  return board.reduce((count, piece) => (piece?.color === color && piece.kind === 'k' ? count + 1 : count), 0);
}

/** 空棋盘：90 格全空，供摆棋时逐格放置。 */
export function initialBoard(): (Piece | null)[] {
  return new Array<Piece | null>(BOARD_SQUARES).fill(null);
}

export function parseFen(fen: string): Position {
  const fields = fen.trim().split(/\s+/);
  const boardField = fields[0];
  if (!boardField || fields.length < 2) throw new Error(`FEN 字段不足：${fen}`);
  const rows = boardField.split('/');
  if (rows.length !== BOARD_RANKS) throw new Error(`FEN 必须是 ${BOARD_RANKS} 行`);

  const board = initialBoard();
  for (let rowIndex = 0; rowIndex < rows.length; rowIndex += 1) {
    const rank = BOARD_RANKS - 1 - rowIndex;
    let file = 0;
    for (const letter of rows[rowIndex] ?? '') {
      if (letter >= '1' && letter <= '9') {
        file += Number(letter);
        continue;
      }
      const piece = decodeLetter(letter);
      if (!piece) throw new Error(`FEN 含非法字符：${letter}`);
      if (file >= BOARD_FILES) throw new Error('FEN 每行必须是 9 格');
      board[(BOARD_RANKS - 1 - rank) * BOARD_FILES + file] = piece;
      file += 1;
    }
    if (file !== BOARD_FILES) throw new Error('FEN 每行必须是 9 格');
  }

  const sideField = fields[1];
  if (sideField !== 'w' && sideField !== 'b') throw new Error('FEN 行棋方必须是 w 或 b');
  const halfmove = parseCounter(fields[4] ?? '0', '半回合数');
  const fullmove = parseCounter(fields[5] ?? '1', '回合数');
  if (fullmove < 1) throw new Error('FEN 回合数必须从 1 开始');
  if (countKings(board, 'red') > 1 || countKings(board, 'black') > 1) {
    throw new Error('FEN 每方最多一枚将帅');
  }

  return { board, side: sideField === 'w' ? 'red' : 'black', halfmove, fullmove };
}

export function formatFen(position: Position): string {
  if (position.board.length !== BOARD_SQUARES) throw new Error(`棋盘必须是 ${BOARD_SQUARES} 格`);
  const rows: string[] = [];
  for (let rowIndex = 0; rowIndex < BOARD_RANKS; rowIndex += 1) {
    let row = '';
    let empty = 0;
    for (let file = 0; file < BOARD_FILES; file += 1) {
      const piece = position.board[rowIndex * BOARD_FILES + file] ?? null;
      if (!piece) {
        empty += 1;
        continue;
      }
      if (empty > 0) {
        row += String(empty);
        empty = 0;
      }
      row += encodeLetter(piece);
    }
    if (empty > 0) row += String(empty);
    rows.push(row);
  }
  const side = position.side === 'red' ? 'w' : 'b';
  return `${rows.join('/')} ${side} - - ${position.halfmove} ${position.fullmove}`;
}

export function startPosition(): Position {
  return parseFen(START_FEN);
}

/** 格子编号 → UCI 坐标（如 81 → 'a0'）。 */
export function squareName(index: number): string {
  if (!Number.isInteger(index) || index < 0 || index >= BOARD_SQUARES) {
    throw new Error(`格子编号越界：${index}`);
  }
  const file = index % BOARD_FILES;
  const rank = BOARD_RANKS - 1 - Math.floor(index / BOARD_FILES);
  return `${FILE_LETTERS[file]}${rank}`;
}

/** UCI 坐标 → 格子编号（如 'a0' → 81）。 */
export function squareIndex(name: string): number {
  if (!/^[a-i][0-9]$/.test(name)) throw new Error(`非法格子名：${name}`);
  const file = name.charCodeAt(0) - 'a'.charCodeAt(0);
  const rank = Number(name.charAt(1));
  return (BOARD_RANKS - 1 - rank) * BOARD_FILES + file;
}

export function moveToUci(move: Move): string {
  return `${squareName(move.from)}${squareName(move.to)}`;
}

export function parseUci(text: string): Move {
  if (!/^[a-i][0-9][a-i][0-9]$/.test(text)) throw new Error(`非法 UCI 着法：${text}`);
  return { from: squareIndex(text.slice(0, 2)), to: squareIndex(text.slice(2, 4)) };
}
