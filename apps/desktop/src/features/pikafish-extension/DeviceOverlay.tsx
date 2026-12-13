/**
 * 设备画面上的覆盖层：网格圆点、识别出的棋子、推荐着法箭头；
 * 虚拟棋盘（没有叠设备画面时）是一块透明的全息棋盘：霓虹线、九宫、楚河汉界和发光的棋子，直接浮在面板背景上。
 * 纯 SVG 展示，坐标全部来自标定网格，和截图像素一一对应。
 */
import type { ReactNode } from 'react';

import { FILES, RANKS, cellCenter, squareCenter, type Calibration } from './device-calibration';
import type { Recognition } from './board-diff';
import { pieceNames, type Move, type Piece } from './types';

const COLS = FILES - 1;
const ROWS = RANKS - 1;

/** 全息配色：棋盘线和黑方是青绿，红方是珊瑚红，推荐着法是琥珀色。 */
const TEAL = '#2de2c8';
const MINT = '#8affdf';
const CORAL = '#ff6b6b';

/** 渐变、发光、箭头：整张 SVG 共用。 */
export function OverlayDefs(): ReactNode {
  return (
    <defs>
      <marker id="pikafish-arrow" markerWidth="4" markerHeight="4" refX="2.5" refY="2" orient="auto">
        <path d="M0,0 L4,2 L0,4 z" className="pikafish-device-arrowhead" />
      </marker>
      <radialGradient id="pikafish-holo-black" cx="50%" cy="42%" r="62%">
        <stop offset="0" stopColor="rgb(30 110 100)" stopOpacity="0.5" />
        <stop offset="1" stopColor="rgb(6 26 30)" stopOpacity="0.82" />
      </radialGradient>
      <radialGradient id="pikafish-holo-red" cx="50%" cy="42%" r="62%">
        <stop offset="0" stopColor="rgb(130 36 44)" stopOpacity="0.5" />
        <stop offset="1" stopColor="rgb(34 10 16)" stopOpacity="0.82" />
      </radialGradient>
      <linearGradient id="pikafish-holo-sheet" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stopColor={TEAL} stopOpacity="0.1" />
        <stop offset="1" stopColor={TEAL} stopOpacity="0.02" />
      </linearGradient>
      <filter id="pikafish-neon" x="-30%" y="-30%" width="160%" height="160%">
        <feGaussianBlur in="SourceGraphic" stdDeviation="1.8" result="blur" />
        <feMerge>
          <feMergeNode in="blur" />
          <feMergeNode in="SourceGraphic" />
        </feMerge>
      </filter>
      <filter id="pikafish-glow" x="-40%" y="-40%" width="180%" height="180%">
        <feDropShadow dx="0" dy="0" stdDeviation="3.2" floodColor="#ffd166" floodOpacity="0.95" />
      </filter>
    </defs>
  );
}

/** 截图上的交叉点圆点 + 外框（拖网格时对位用）。 */
export function GridDots({ calibration }: { calibration: Calibration }): ReactNode {
  const radius = Math.max(2, Math.min(calibration.dx, calibration.dy) * 0.07);
  const first = cellCenter(calibration, 0, 0);
  const last = cellCenter(calibration, COLS, ROWS);
  const dots: ReactNode[] = [];
  for (let row = 0; row < RANKS; row += 1) {
    for (let col = 0; col < FILES; col += 1) {
      const { x, y } = cellCenter(calibration, col, row);
      dots.push(<circle key={`${col}:${row}`} cx={x} cy={y} r={radius} className="pikafish-device-dot" />);
    }
  }
  return (
    <>
      <rect
        x={first.x}
        y={first.y}
        width={last.x - first.x}
        height={last.y - first.y}
        rx={radius * 2}
        className="pikafish-device-frame"
        vectorEffect="non-scaling-stroke"
      />
      {dots}
    </>
  );
}

/** 网格范围 + 四个角的手柄：拖中间移动，拖角缩放（按住 Shift 自由拉伸）。 */
export function GridHandles({ calibration, radius }: { calibration: Calibration; radius: number }): ReactNode {
  const left = calibration.x0;
  const top = calibration.y0;
  const right = calibration.x0 + COLS * calibration.dx;
  const bottom = calibration.y0 + ROWS * calibration.dy;
  return (
    <>
      <rect
        x={left}
        y={top}
        width={right - left}
        height={bottom - top}
        className="pikafish-grid-body"
        vectorEffect="non-scaling-stroke"
      />
      {(
        [
          [left, top],
          [right, top],
          [left, bottom],
          [right, bottom],
        ] as const
      ).map(([x, y]) => (
        <circle key={`${x}:${y}`} cx={x} cy={y} r={radius} className="pikafish-grid-handle" />
      ))}
    </>
  );
}

/** 起点 + 终点两个落点环和带光晕的箭头。 */
export function BestMoveArrow({ calibration, move }: { calibration: Calibration; move: Move }): ReactNode {
  const from = squareCenter(calibration, move.from);
  const to = squareCenter(calibration, move.to);
  const size = Math.min(calibration.dx, calibration.dy);
  return (
    <g className="pikafish-device-best" filter="url(#pikafish-glow)">
      <circle cx={from.x} cy={from.y} r={size * 0.47} />
      <line x1={from.x} y1={from.y} x2={to.x} y2={to.y} strokeWidth={size * 0.1} markerEnd="url(#pikafish-arrow)" />
      <circle cx={to.x} cy={to.y} r={size * 0.47} />
    </g>
  );
}

function glyph(piece: Piece): string {
  return pieceNames[piece.color][piece.kind];
}

/** 认出的棋子。`solid`：隐藏截图后画成真正的棋子；否则只在截图上的棋子旁贴一块半透明标牌。 */
export function PieceMarks({
  calibration,
  recognition,
  solid,
}: {
  calibration: Calibration;
  recognition: Recognition | null;
  solid: boolean;
}): ReactNode {
  if (!recognition) return null;
  const size = Math.min(calibration.dx, calibration.dy);
  const unsure = new Set(recognition.unsure);
  return (
    <>
      {recognition.board.map((piece, index) => {
        if (!piece && !unsure.has(index)) return null;
        const { x, y } = squareCenter(calibration, index);
        const tone = piece?.color === 'red' ? CORAL : MINT;
        return (
          <g key={index} data-square={index} className={solid ? 'pikafish-device-piece is-solid' : 'pikafish-device-piece'}>
            {piece && solid ? (
              <g filter="url(#pikafish-neon)">
                <circle
                  cx={x}
                  cy={y}
                  r={size * 0.45}
                  fill={piece.color === 'red' ? 'url(#pikafish-holo-red)' : 'url(#pikafish-holo-black)'}
                  stroke={tone}
                  strokeWidth={size * 0.035}
                />
                <circle
                  cx={x}
                  cy={y}
                  r={size * 0.36}
                  fill="none"
                  stroke={tone}
                  strokeOpacity={0.5}
                  strokeWidth={size * 0.014}
                  strokeDasharray={`${size * 0.1} ${size * 0.05}`}
                />
                <text
                  x={x}
                  y={y + size * 0.02}
                  fontSize={size * 0.48}
                  textAnchor="middle"
                  dominantBaseline="central"
                  fill={tone}
                  className="pikafish-device-glyph"
                >
                  {glyph(piece)}
                </text>
              </g>
            ) : null}
            {piece && !solid ? (
              <>
                <circle
                  cx={x}
                  cy={y}
                  r={size * 0.27}
                  fill="rgba(12, 14, 18, 0.72)"
                  stroke={piece.color === 'red' ? '#ff7b6b' : '#e9edf2'}
                  strokeWidth={size * 0.03}
                />
                <text
                  x={x}
                  y={y}
                  fontSize={size * 0.32}
                  textAnchor="middle"
                  dominantBaseline="central"
                  className={piece.color === 'red' ? 'pikafish-device-label is-red' : 'pikafish-device-label is-black'}
                >
                  {glyph(piece)}
                </text>
              </>
            ) : null}
            {unsure.has(index) ? <circle cx={x} cy={y} r={size * 0.42} className="pikafish-device-unsure" /> : null}
          </g>
        );
      })}
    </>
  );
}

/** 星位小角标：炮位、兵位。 */
function ticks(calibration: Calibration, col: number, row: number): ReactNode {
  const { x, y } = cellCenter(calibration, col, row);
  const gap = Math.min(calibration.dx, calibration.dy) * 0.1;
  const length = Math.min(calibration.dx, calibration.dy) * 0.2;
  const parts: string[] = [];
  for (const sx of [-1, 1]) {
    if ((col === 0 && sx < 0) || (col === COLS && sx > 0)) continue;
    for (const sy of [-1, 1]) {
      parts.push(`M${x + sx * gap},${y + sy * (gap + length)} L${x + sx * gap},${y + sy * gap} L${x + sx * (gap + length)},${y + sy * gap}`);
    }
  }
  return <path key={`${col}:${row}`} d={parts.join(' ')} className="pikafish-device-tick" />;
}

/** 四个角的括号（科幻取景框）。 */
function brackets(left: number, top: number, right: number, bottom: number, length: number): string {
  return [
    `M${left},${top + length} L${left},${top} L${left + length},${top}`,
    `M${right - length},${top} L${right},${top} L${right},${top + length}`,
    `M${right},${bottom - length} L${right},${bottom} L${right - length},${bottom}`,
    `M${left + length},${bottom} L${left},${bottom} L${left},${bottom - length}`,
  ].join(' ');
}

/** 虚拟棋盘本体：透明的全息棋盘（霓虹线、九宫斜线、楚河汉界、四角取景括号）。 */
export function BoardBackdrop({ calibration }: { calibration: Calibration }): ReactNode {
  const { x0, y0, dx, dy } = calibration;
  const point = (col: number, row: number): string => {
    const { x, y } = cellCenter(calibration, col, row);
    return `${x},${y}`;
  };
  const lines: string[] = [];
  for (let row = 0; row < RANKS; row += 1) lines.push(`M${point(0, row)} L${point(COLS, row)}`);
  for (let col = 0; col < FILES; col += 1) {
    if (col === 0 || col === COLS) lines.push(`M${point(col, 0)} L${point(col, ROWS)}`);
    else lines.push(`M${point(col, 0)} L${point(col, 4)} M${point(col, 5)} L${point(col, ROWS)}`);
  }
  for (const top of [0, 7]) {
    lines.push(`M${point(3, top)} L${point(5, top + 2)} M${point(5, top)} L${point(3, top + 2)}`);
  }
  const size = Math.min(dx, dy);
  const river = cellCenter(calibration, 0, 4);
  const margin = 0.62;
  const left = x0 - dx * margin;
  const top = y0 - dy * margin;
  const right = x0 + COLS * dx + dx * margin;
  const bottom = y0 + ROWS * dy + dy * margin;
  const marks: [number, number][] = [
    [1, 2],
    [7, 2],
    [1, 7],
    [7, 7],
    ...[0, 2, 4, 6, 8].flatMap((col): [number, number][] => [
      [col, 3],
      [col, 6],
    ]),
  ];
  return (
    <g className="pikafish-device-backdrop">
      <rect
        x={left}
        y={top}
        width={right - left}
        height={bottom - top}
        rx={size * 0.06}
        fill="url(#pikafish-holo-sheet)"
        stroke={TEAL}
        strokeOpacity={0.3}
        strokeWidth={size * 0.012}
      />
      <path
        d={brackets(left, top, right, bottom, size * 0.5)}
        className="pikafish-device-bracket"
        strokeWidth={size * 0.04}
        filter="url(#pikafish-neon)"
      />
      <rect
        x={x0 - dx * 0.18}
        y={y0 - dy * 0.18}
        width={COLS * dx + dx * 0.36}
        height={ROWS * dy + dy * 0.36}
        fill="none"
        stroke={TEAL}
        strokeOpacity={0.55}
        strokeWidth={size * 0.016}
      />
      <path d={lines.join(' ')} className="pikafish-device-line" strokeWidth={size * 0.022} filter="url(#pikafish-neon)" />
      {marks.map(([col, row]) => ticks(calibration, col, row))}
      <text
        x={river.x + dx * 1.7}
        y={river.y + dy * 0.5}
        fontSize={size * 0.46}
        textAnchor="middle"
        dominantBaseline="central"
        className="pikafish-device-river"
      >
        楚 河
      </text>
      <text
        x={river.x + dx * 6.3}
        y={river.y + dy * 0.5}
        fontSize={size * 0.46}
        textAnchor="middle"
        dominantBaseline="central"
        className="pikafish-device-river"
      >
        汉 界
      </text>
    </g>
  );
}
