/**
 * 棋盘上的覆盖层：虚拟棋盘（透明全息风：霓虹线、发光黑白子、琥珀色推荐落点），
 * 以及校准时叠在设备画面上的网格圆点、棋子标记和拖动手柄。纯 SVG 展示。
 */
import type { ReactNode } from 'react';

import { SIZE, indexOf, type Board } from './board';
import { SPANS, pointCenter, type Calibration } from './grid';
import type { AnalysisLine, Point } from './sdk';

const TEAL = '#2de2c8';
const MINT = '#8affdf';
const AMBER = '#ffd166';

/** 星位：15 路棋盘上的五个小点。 */
const STARS: readonly Point[] = [
  { x: 3, y: 3 },
  { x: 11, y: 3 },
  { x: 7, y: 7 },
  { x: 3, y: 11 },
  { x: 11, y: 11 },
];

const LETTERS = 'ABCDEFGHIJKLMNO';

/** 渐变、发光：整张 SVG 共用。 */
export function OverlayDefs(): ReactNode {
  return (
    <defs>
      <radialGradient id="gomoku-holo-black" cx="40%" cy="36%" r="70%">
        <stop offset="0" stopColor="rgb(40 70 70)" stopOpacity="0.95" />
        <stop offset="1" stopColor="rgb(4 12 16)" stopOpacity="0.96" />
      </radialGradient>
      <radialGradient id="gomoku-holo-white" cx="40%" cy="36%" r="70%">
        <stop offset="0" stopColor="rgb(255 255 255)" stopOpacity="0.95" />
        <stop offset="1" stopColor="rgb(170 230 224)" stopOpacity="0.82" />
      </radialGradient>
      <linearGradient id="gomoku-holo-sheet" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stopColor={TEAL} stopOpacity="0.1" />
        <stop offset="1" stopColor={TEAL} stopOpacity="0.02" />
      </linearGradient>
      <filter id="gomoku-neon" x="-30%" y="-30%" width="160%" height="160%">
        <feGaussianBlur in="SourceGraphic" stdDeviation="1.8" result="blur" />
        <feMerge>
          <feMergeNode in="blur" />
          <feMergeNode in="SourceGraphic" />
        </feMerge>
      </filter>
      <filter id="gomoku-glow" x="-60%" y="-60%" width="220%" height="220%">
        <feDropShadow dx="0" dy="0" stdDeviation="3" floodColor={AMBER} floodOpacity="0.95" />
      </filter>
    </defs>
  );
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

/** 虚拟棋盘本体：透明的全息棋盘（霓虹线、星位、坐标、四角取景括号）。 */
export function Backdrop({ grid }: { grid: Calibration }): ReactNode {
  const { x0, y0, dx, dy } = grid;
  const size = Math.min(dx, dy);
  const margin = 0.8;
  const left = x0 - dx * margin;
  const top = y0 - dy * margin;
  const right = x0 + SPANS * dx + dx * margin;
  const bottom = y0 + SPANS * dy + dy * margin;
  const lines: string[] = [];
  for (let index = 0; index < SIZE; index += 1) {
    lines.push(`M${x0},${y0 + index * dy} L${x0 + SPANS * dx},${y0 + index * dy}`);
    lines.push(`M${x0 + index * dx},${y0} L${x0 + index * dx},${y0 + SPANS * dy}`);
  }
  return (
    <g className="gomoku-backdrop">
      <rect
        x={left}
        y={top}
        width={right - left}
        height={bottom - top}
        rx={size * 0.06}
        fill="url(#gomoku-holo-sheet)"
        stroke={TEAL}
        strokeOpacity={0.3}
        strokeWidth={size * 0.012}
      />
      <path d={brackets(left, top, right, bottom, size * 0.9)} className="gomoku-bracket" strokeWidth={size * 0.05} filter="url(#gomoku-neon)" />
      <path d={lines.join(' ')} className="gomoku-line" strokeWidth={size * 0.026} filter="url(#gomoku-neon)" />
      {STARS.map((star) => {
        const center = pointCenter(grid, star);
        return <circle key={`${star.x}:${star.y}`} cx={center.x} cy={center.y} r={size * 0.09} className="gomoku-star" />;
      })}
      {Array.from({ length: SIZE }, (_, index) => (
        <g key={index} className="gomoku-coord">
          <text x={x0 + index * dx} y={top + size * 0.5} fontSize={size * 0.32} textAnchor="middle" dominantBaseline="central">
            {LETTERS[index]}
          </text>
          <text x={left + size * 0.42} y={y0 + index * dy} fontSize={size * 0.32} textAnchor="middle" dominantBaseline="central">
            {index + 1}
          </text>
        </g>
      ))}
    </g>
  );
}

/** 虚拟棋盘上的棋子：黑子深色带薄荷边，白子亮白发光；最后一手加一个珊瑚红小点。 */
export function Stones({
  grid,
  board,
  lastStone,
}: {
  grid: Calibration;
  board: Board;
  lastStone: Point | null;
}): ReactNode {
  const size = Math.min(grid.dx, grid.dy);
  const stones: ReactNode[] = [];
  for (let y = 0; y < SIZE; y += 1) {
    for (let x = 0; x < SIZE; x += 1) {
      const cell = board[y * SIZE + x];
      if (!cell) continue;
      const { x: cx, y: cy } = pointCenter(grid, { x, y });
      const isLast = lastStone !== null && lastStone.x === x && lastStone.y === y;
      stones.push(
        <g key={`${x}:${y}`} data-point={`${x},${y}`} className={`gomoku-stone is-${cell}`} filter="url(#gomoku-neon)">
          <circle
            cx={cx}
            cy={cy}
            r={size * 0.43}
            fill={cell === 'black' ? 'url(#gomoku-holo-black)' : 'url(#gomoku-holo-white)'}
            stroke={cell === 'black' ? MINT : '#ffffff'}
            strokeWidth={size * 0.04}
          />
          {isLast ? <circle cx={cx} cy={cy} r={size * 0.12} className="gomoku-last" /> : null}
        </g>,
      );
    }
  }
  return <>{stones}</>;
}

/** 校准时叠在设备画面上的棋子标记：只套一圈，不遮住画面里真实的棋子。 */
export function StoneMarks({ grid, board }: { grid: Calibration; board: Board | null }): ReactNode {
  if (!board) return null;
  const size = Math.min(grid.dx, grid.dy);
  const marks: ReactNode[] = [];
  for (let y = 0; y < SIZE; y += 1) {
    for (let x = 0; x < SIZE; x += 1) {
      const cell = board[y * SIZE + x];
      if (!cell) continue;
      const { x: cx, y: cy } = pointCenter(grid, { x, y });
      marks.push(
        <circle
          key={`${x}:${y}`}
          cx={cx}
          cy={cy}
          r={size * 0.36}
          fill="none"
          stroke={cell === 'black' ? MINT : '#ffffff'}
          strokeWidth={size * 0.06}
          strokeDasharray={cell === 'black' ? undefined : `${size * 0.14} ${size * 0.1}`}
        />,
      );
    }
  }
  return <>{marks}</>;
}

/** 推荐落点：第 1 候选是琥珀色发光大环，其余候选是细环加序号。 */
export function Candidates({ grid, lines }: { grid: Calibration; lines: readonly AnalysisLine[] }): ReactNode {
  const size = Math.min(grid.dx, grid.dy);
  const seen = new Set<number>();
  return (
    <g className="gomoku-candidates">
      {lines.map((line, rank) => {
        const move = line.pv[0];
        if (!move || seen.has(indexOf(move))) return null;
        seen.add(indexOf(move));
        const { x, y } = pointCenter(grid, move);
        const best = rank === 0;
        return (
          <g key={line.multipv} data-rank={rank + 1} className={best ? 'gomoku-candidate is-best' : 'gomoku-candidate'} filter={best ? 'url(#gomoku-glow)' : undefined}>
            <circle cx={x} cy={y} r={size * (best ? 0.46 : 0.36)} strokeWidth={size * (best ? 0.07 : 0.04)} />
            <text x={x} y={y} fontSize={size * (best ? 0.42 : 0.3)} textAnchor="middle" dominantBaseline="central">
              {rank + 1}
            </text>
          </g>
        );
      })}
    </g>
  );
}

/** 校准时的交叉点圆点 + 外框（拖网格时对位用）。 */
export function GridDots({ grid }: { grid: Calibration }): ReactNode {
  const radius = Math.max(2, Math.min(grid.dx, grid.dy) * 0.07);
  const dots: ReactNode[] = [];
  for (let y = 0; y < SIZE; y += 1) {
    for (let x = 0; x < SIZE; x += 1) {
      const { x: cx, y: cy } = pointCenter(grid, { x, y });
      dots.push(<circle key={`${x}:${y}`} cx={cx} cy={cy} r={radius} className="gomoku-dot" />);
    }
  }
  return (
    <>
      <rect
        x={grid.x0}
        y={grid.y0}
        width={SPANS * grid.dx}
        height={SPANS * grid.dy}
        rx={radius * 2}
        className="gomoku-frame"
        vectorEffect="non-scaling-stroke"
      />
      {dots}
    </>
  );
}

/** 网格范围 + 四个角的手柄：拖中间移动，拖角缩放（按住 Shift 自由拉伸）。 */
export function GridHandles({ grid, radius }: { grid: Calibration; radius: number }): ReactNode {
  const left = grid.x0;
  const top = grid.y0;
  const right = grid.x0 + SPANS * grid.dx;
  const bottom = grid.y0 + SPANS * grid.dy;
  return (
    <>
      <rect x={left} y={top} width={right - left} height={bottom - top} className="gomoku-grid-body" vectorEffect="non-scaling-stroke" />
      {(
        [
          [left, top],
          [right, top],
          [left, bottom],
          [right, bottom],
        ] as const
      ).map(([x, y]) => (
        <circle key={`${x}:${y}`} cx={x} cy={y} r={radius} className="gomoku-grid-handle" />
      ))}
    </>
  );
}

