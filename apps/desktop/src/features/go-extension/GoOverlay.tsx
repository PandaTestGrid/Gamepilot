/**
 * 棋盘上的覆盖层：虚拟棋盘（透明全息风：霓虹线、发光黑白子、琥珀色推荐落点），
 * 以及校准时叠在设备画面上的网格圆点、棋子标记和拖动手柄。纯 SVG 展示。路数 9 / 13 / 19 都用同一套。
 */
import type { ReactNode } from 'react';

import { indexOf, notation, sizeOf, starPoints, type Board } from './board';
import { pointCenter, spans, type Calibration } from './grid';
import type { AnalysisLine, Point } from './sdk';

const TEAL = '#2de2c8';
const MINT = '#8affdf';
const AMBER = '#ffd166';

/** 渐变、发光：整张 SVG 共用。 */
export function OverlayDefs(): ReactNode {
  return (
    <defs>
      <radialGradient id="go-holo-black" cx="40%" cy="36%" r="70%">
        <stop offset="0" stopColor="rgb(40 70 70)" stopOpacity="0.95" />
        <stop offset="1" stopColor="rgb(4 12 16)" stopOpacity="0.96" />
      </radialGradient>
      <radialGradient id="go-holo-white" cx="40%" cy="36%" r="70%">
        <stop offset="0" stopColor="rgb(255 255 255)" stopOpacity="0.95" />
        <stop offset="1" stopColor="rgb(170 230 224)" stopOpacity="0.82" />
      </radialGradient>
      <linearGradient id="go-holo-sheet" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stopColor={TEAL} stopOpacity="0.1" />
        <stop offset="1" stopColor={TEAL} stopOpacity="0.02" />
      </linearGradient>
      <filter id="go-neon" x="-30%" y="-30%" width="160%" height="160%">
        <feGaussianBlur in="SourceGraphic" stdDeviation="1.8" result="blur" />
        <feMerge>
          <feMergeNode in="blur" />
          <feMergeNode in="SourceGraphic" />
        </feMerge>
      </filter>
      <filter id="go-glow" x="-60%" y="-60%" width="220%" height="220%">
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
export function Backdrop({ grid, size }: { grid: Calibration; size: number }): ReactNode {
  const { x0, y0, dx, dy } = grid;
  const unit = Math.min(dx, dy);
  const span = spans(size);
  const margin = 0.8;
  const left = x0 - dx * margin;
  const top = y0 - dy * margin;
  const right = x0 + span * dx + dx * margin;
  const bottom = y0 + span * dy + dy * margin;
  const lines: string[] = [];
  for (let index = 0; index < size; index += 1) {
    lines.push(`M${x0},${y0 + index * dy} L${x0 + span * dx},${y0 + index * dy}`);
    lines.push(`M${x0 + index * dx},${y0} L${x0 + index * dx},${y0 + span * dy}`);
  }
  return (
    <g className="go-backdrop">
      <rect
        x={left}
        y={top}
        width={right - left}
        height={bottom - top}
        rx={unit * 0.06}
        fill="url(#go-holo-sheet)"
        stroke={TEAL}
        strokeOpacity={0.3}
        strokeWidth={unit * 0.012}
      />
      <path d={brackets(left, top, right, bottom, unit * 0.9)} className="go-bracket" strokeWidth={unit * 0.05} filter="url(#go-neon)" />
      <path d={lines.join(' ')} className="go-line" strokeWidth={unit * 0.026} filter="url(#go-neon)" />
      {starPoints(size).map((star) => {
        const center = pointCenter(grid, star);
        return <circle key={`${star.x}:${star.y}`} cx={center.x} cy={center.y} r={unit * 0.1} className="go-star" />;
      })}
      {Array.from({ length: size }, (_, index) => (
        <g key={index} className="go-coord">
          <text x={x0 + index * dx} y={top + unit * 0.5} fontSize={unit * 0.32} textAnchor="middle" dominantBaseline="central">
            {notation({ x: index, y: 0 }, size).replace(/\d+$/, '')}
          </text>
          <text x={left + unit * 0.42} y={y0 + index * dy} fontSize={unit * 0.32} textAnchor="middle" dominantBaseline="central">
            {size - index}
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
  const size = sizeOf(board);
  const unit = Math.min(grid.dx, grid.dy);
  const stones: ReactNode[] = [];
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const cell = board[y * size + x];
      if (!cell) continue;
      const { x: cx, y: cy } = pointCenter(grid, { x, y });
      const isLast = lastStone !== null && lastStone.x === x && lastStone.y === y;
      stones.push(
        <g key={`${x}:${y}`} data-point={`${x},${y}`} className={`go-stone is-${cell}`} filter="url(#go-neon)">
          <circle
            cx={cx}
            cy={cy}
            r={unit * 0.47}
            fill={cell === 'black' ? 'url(#go-holo-black)' : 'url(#go-holo-white)'}
            stroke={cell === 'black' ? MINT : '#ffffff'}
            strokeWidth={unit * 0.04}
          />
          {isLast ? <circle cx={cx} cy={cy} r={unit * 0.13} className="go-last" /> : null}
        </g>,
      );
    }
  }
  return <>{stones}</>;
}

/** 校准时叠在设备画面上的棋子标记：只套一圈，不遮住画面里真实的棋子。 */
export function StoneMarks({ grid, board }: { grid: Calibration; board: Board | null }): ReactNode {
  if (!board) return null;
  const size = sizeOf(board);
  const unit = Math.min(grid.dx, grid.dy);
  const marks: ReactNode[] = [];
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const cell = board[y * size + x];
      if (!cell) continue;
      const { x: cx, y: cy } = pointCenter(grid, { x, y });
      marks.push(
        <circle
          key={`${x}:${y}`}
          cx={cx}
          cy={cy}
          r={unit * 0.36}
          fill="none"
          stroke={cell === 'black' ? MINT : '#ffffff'}
          strokeWidth={unit * 0.06}
          strokeDasharray={cell === 'black' ? undefined : `${unit * 0.14} ${unit * 0.1}`}
        />,
      );
    }
  }
  return <>{marks}</>;
}

/** 推荐落点：第 1 候选是琥珀色发光大环，其余候选是细环加序号；虚着不画。 */
export function Candidates({
  grid,
  lines,
  size,
}: {
  grid: Calibration;
  lines: readonly AnalysisLine[];
  size: number;
}): ReactNode {
  const unit = Math.min(grid.dx, grid.dy);
  const seen = new Set<number>();
  return (
    <g className="go-candidates">
      {lines.map((line, rank) => {
        const move = line.move;
        if (move === 'pass' || seen.has(indexOf(move, size))) return null;
        seen.add(indexOf(move, size));
        const { x, y } = pointCenter(grid, move);
        const best = rank === 0;
        return (
          <g key={line.multipv} data-rank={rank + 1} className={best ? 'go-candidate is-best' : 'go-candidate'} filter={best ? 'url(#go-glow)' : undefined}>
            <circle cx={x} cy={y} r={unit * (best ? 0.5 : 0.38)} strokeWidth={unit * (best ? 0.07 : 0.04)} />
            <text x={x} y={y} fontSize={unit * (best ? 0.46 : 0.32)} textAnchor="middle" dominantBaseline="central">
              {rank + 1}
            </text>
          </g>
        );
      })}
    </g>
  );
}

/** 校准时的交叉点圆点 + 外框（拖网格时对位用）。 */
export function GridDots({ grid, size }: { grid: Calibration; size: number }): ReactNode {
  const radius = Math.max(2, Math.min(grid.dx, grid.dy) * 0.07);
  const span = spans(size);
  const dots: ReactNode[] = [];
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const { x: cx, y: cy } = pointCenter(grid, { x, y });
      dots.push(<circle key={`${x}:${y}`} cx={cx} cy={cy} r={radius} className="go-dot" />);
    }
  }
  return (
    <>
      <rect
        x={grid.x0}
        y={grid.y0}
        width={span * grid.dx}
        height={span * grid.dy}
        rx={radius * 2}
        className="go-frame"
        vectorEffect="non-scaling-stroke"
      />
      {dots}
    </>
  );
}

/** 网格范围 + 四个角的手柄：拖中间移动，拖角缩放（按住 Shift 自由拉伸）。 */
export function GridHandles({ grid, size, radius }: { grid: Calibration; size: number; radius: number }): ReactNode {
  const span = spans(size);
  const left = grid.x0;
  const top = grid.y0;
  const right = grid.x0 + span * grid.dx;
  const bottom = grid.y0 + span * grid.dy;
  return (
    <>
      <rect x={left} y={top} width={right - left} height={bottom - top} className="go-grid-body" vectorEffect="non-scaling-stroke" />
      {(
        [
          [left, top],
          [right, top],
          [left, bottom],
          [right, bottom],
        ] as const
      ).map(([x, y]) => (
        <circle key={`${x}:${y}`} cx={x} cy={y} r={radius} className="go-grid-handle" />
      ))}
    </>
  );
}
