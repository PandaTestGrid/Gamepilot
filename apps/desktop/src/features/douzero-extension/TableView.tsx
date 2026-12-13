/**
 * 斗地主虚拟牌桌：透明全息风的单张 SVG。纯展示：手牌、底牌、各家最近一手、剩余张数、记牌器、建议。
 * 铺满父容器（宽高 100%，meet 缩放），坐标见 table-layout.ts。
 */
import { memo, useRef, type KeyboardEvent, type ReactNode } from 'react';

import { AMBER, CardRow, TableDefs } from './TableCards';
import { seatNames, type Seat } from './sdk';
import {
  BOTTOM_CARD,
  HAND_CARD,
  PLAYED_CARD,
  SEAT_ALIGN,
  VIEW_H,
  VIEW_W,
  ZONES,
  bottomLayout,
  chipGlyph,
  chipRects,
  isJoker,
  type Rect,
} from './table-layout';

export interface TableViewProps {
  hand: readonly number[];
  bottom: readonly number[];
  played: Readonly<Record<Seat, readonly number[]>>;
  passed: Readonly<Record<Seat, boolean>>;
  remaining: Readonly<Record<Seat, number>> | null;
  landlord: Seat | null;
  turn: Seat | null;
  advice: readonly number[] | null;
  unseen: Readonly<Record<number, number>> | null;
  /** 点座位上的「地主 / 农民」字样，把这个座位设为地主。不传就不可点。 */
  onChooseLandlord?: (seat: Seat) => void;
  /** 交换上家与下家（点中间的 ⇄，或把一个座位拖到另一个座位上）。不传就不可交换。 */
  onSwapSides?: () => void;
}

const SEATS: readonly Seat[] = ['up', 'down', 'self'];
const RING_RADIUS = 26;
const RING_LENGTH = 2 * Math.PI * RING_RADIUS;
const FULL_HAND = 20;

/** 四个角的取景括号。 */
function brackets(left: number, top: number, right: number, bottom: number, length: number): string {
  return [
    `M${left},${top + length} L${left},${top} L${left + length},${top}`,
    `M${right - length},${top} L${right},${top} L${right},${top + length}`,
    `M${right},${bottom - length} L${right},${bottom} L${right - length},${bottom}`,
    `M${left + length},${bottom} L${left},${bottom} L${left},${bottom - length}`,
  ].join(' ');
}

function Frame(): ReactNode {
  return (
    <g className="dz-table-frame" aria-hidden>
      <path d={brackets(6, 6, VIEW_W - 6, VIEW_H - 6, 26)} className="dz-table-bracket" strokeWidth={2.4} filter="url(#dz-table-neon)" />
      <rect x={200} y={150} width={600} height={290} rx={26} className="dz-table-felt" />
    </g>
  );
}

const Chips = memo(function Chips({ unseen }: { unseen: Readonly<Record<number, number>> | null }): ReactNode {
  return (
    <g data-testid="dz-unseen">
      {chipRects().map(({ rank, x, y, width, height }) => {
        const count = unseen ? (unseen[rank] ?? 0) : null;
        const joker = isJoker(rank);
        const empty = count === null || count <= 0;
        return (
          <g
            key={rank}
            className={`dz-table-chip${joker ? ' is-joker' : ''}${empty ? ' is-empty' : ''}`}
            data-rank={rank}
            data-unseen={count ?? undefined}
          >
            <rect x={x} y={y} width={width} height={height} rx={7} className="dz-table-chip-box" />
            <text x={x + width / 2} y={y + 15} className="dz-table-chip-rank" textAnchor="middle" dominantBaseline="central">
              {chipGlyph(rank)}
            </text>
            {count === null ? null : (
              <text x={x + width / 2} y={y + 33} className="dz-table-chip-count" textAnchor="middle" dominantBaseline="central">
                {count}
              </text>
            )}
          </g>
        );
      })}
    </g>
  );
});

function Crown({ x, y }: { x: number; y: number }): ReactNode {
  return <path className="dz-table-crown" transform={`translate(${x} ${y})`} d="M0,13 L2,3 L6.5,8.5 L10,0 L13.5,8.5 L18,3 L20,13 Z" filter="url(#dz-table-glow)" />;
}

interface BadgeProps {
  seat: Seat;
  rect: Rect;
  landlord: Seat | null;
  remaining: number | null;
  turn: boolean;
  onChooseLandlord?: (seat: Seat) => void;
  /** 左右两家才能拖：开始拖 / 放下。 */
  onDragStart?: (seat: Seat) => void;
  onDrop?: (seat: Seat) => void;
}

const SeatBadge = memo(function SeatBadge({
  seat,
  rect,
  landlord,
  remaining,
  turn,
  onChooseLandlord,
  onDragStart,
  onDrop,
}: BadgeProps): ReactNode {
  const isLandlord = landlord === seat;
  const arc = remaining === null ? 0 : Math.min(1, Math.max(0, remaining / FULL_HAND));
  const low = remaining !== null && remaining > 0 && remaining <= 2;
  return (
    <g
      className={`dz-table-badge${turn ? ' is-turn' : ''}${onDragStart ? ' is-draggable' : ''}`}
      data-seat={seat}
      data-landlord={isLandlord ? 'true' : undefined}
      data-turn={turn ? 'true' : undefined}
      aria-label={seatNames[seat]}
      transform={`translate(${rect.x} ${rect.y})`}
      onPointerDown={onDragStart ? () => onDragStart(seat) : undefined}
      onPointerUp={onDrop ? () => onDrop(seat) : undefined}
    >
      <rect
        className="dz-table-badge-box"
        width={rect.width}
        height={rect.height}
        rx={14}
        filter={turn ? 'url(#dz-table-glow-mint)' : undefined}
      />
      <text className="dz-table-seat-name" x={14} y={26} dominantBaseline="central">
        {seatNames[seat]}
      </text>
      <g
        className={`dz-table-role-pick${onChooseLandlord ? ' is-pickable' : ''}`}
        role={onChooseLandlord ? 'button' : undefined}
        tabIndex={onChooseLandlord ? 0 : undefined}
        aria-label={onChooseLandlord ? `${seatNames[seat]}设为地主` : undefined}
        aria-pressed={onChooseLandlord ? isLandlord : undefined}
        onClick={onChooseLandlord ? () => onChooseLandlord(seat) : undefined}
        onKeyDown={
          onChooseLandlord
            ? (event: KeyboardEvent<SVGGElement>) => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault();
                  onChooseLandlord(seat);
                }
              }
            : undefined
        }
      >
        {onChooseLandlord ? <rect className="dz-table-role-hit" x={rect.width - 96} y={8} width={92} height={36} rx={8} /> : null}
        {landlord === null ? (
          onChooseLandlord ? (
            <text className="dz-table-role is-unset" data-testid={`dz-role-${seat}`} x={rect.width - 12} y={26} textAnchor="end" dominantBaseline="central">
              地主?
            </text>
          ) : null
        ) : isLandlord ? (
          <g data-testid={`dz-role-${seat}`}>
            <Crown x={rect.width - 76} y={19} />
            <text className="dz-table-role is-landlord" x={rect.width - 12} y={26} textAnchor="end" dominantBaseline="central">
              地主
            </text>
          </g>
        ) : (
          <text className="dz-table-role" data-testid={`dz-role-${seat}`} x={rect.width - 12} y={26} textAnchor="end" dominantBaseline="central">
            农民
          </text>
        )}
      </g>
      {remaining === null ? null : (
        <g className={`dz-table-ring${low ? ' is-low' : ''}`} data-testid={`dz-remaining-${seat}`} data-remaining={remaining}>
          <circle className="dz-table-ring-track" cx={50} cy={72} r={RING_RADIUS} />
          <circle
            className="dz-table-ring-arc"
            cx={50}
            cy={72}
            r={RING_RADIUS}
            strokeDasharray={`${RING_LENGTH * arc} ${RING_LENGTH}`}
            transform="rotate(-90 50 72)"
            filter="url(#dz-table-neon)"
          />
          <text className="dz-table-ring-count" x={50} y={72} textAnchor="middle" dominantBaseline="central">
            {remaining}
          </text>
        </g>
      )}
      {turn ? <path className="dz-table-pointer" d={pointer(seat, rect.width, rect.height)} filter="url(#dz-table-glow-mint)" /> : null}
    </g>
  );
});

/** 轮到该座位时，徽章朝出牌区一侧的小三角（徽章外侧）。 */
function pointer(seat: Seat, width: number, height: number): string {
  const direction = seat === 'down' ? -1 : 1;
  const edge = direction === 1 ? width : 0;
  const base = edge + direction * 5;
  const tip = edge + direction * 17;
  return `M${base},${height / 2 - 9} L${tip},${height / 2} L${base},${height / 2 + 9} Z`;
}
interface PlayedProps {
  seat: Seat;
  cards: readonly number[];
  passed: boolean;
  turn: boolean;
}

const PlayedZone = memo(function PlayedZone({ seat, cards, passed, turn }: PlayedProps): ReactNode {
  const zone = ZONES.played[seat];
  return (
    <g data-testid={`dz-played-${seat}`} data-passed={passed ? 'true' : undefined}>
      {turn ? (
        <rect
          className="dz-table-turn-zone"
          data-testid={`dz-turn-${seat}`}
          x={zone.x - 8}
          y={zone.y - 8}
          width={zone.width + 16}
          height={zone.height + 16}
          rx={14}
          filter="url(#dz-table-glow-mint)"
        />
      ) : null}
      {passed ? (
        <text
          className="dz-table-pass"
          data-testid={`dz-pass-${seat}`}
          x={zone.x + (SEAT_ALIGN[seat] === 'start' ? 8 : SEAT_ALIGN[seat] === 'end' ? zone.width - 8 : zone.width / 2)}
          y={zone.y + zone.height / 2}
          textAnchor={SEAT_ALIGN[seat] === 'start' ? 'start' : SEAT_ALIGN[seat] === 'end' ? 'end' : 'middle'}
          dominantBaseline="central"
        >
          不出
        </text>
      ) : (
        <CardRow cards={cards} area={zone} size={PLAYED_CARD} align={SEAT_ALIGN[seat]} testId={`dz-played-cards-${seat}`} />
      )}
    </g>
  );
});

function BottomCards({ bottom }: { bottom: readonly number[] }): ReactNode {
  if (bottom.length > 0) {
    return <CardRow cards={bottom} area={ZONES.bottom} size={BOTTOM_CARD} preferredStep={BOTTOM_CARD.width * 1.25} testId="dz-bottom" />;
  }
  const layout = bottomLayout(3);
  return (
    <g data-testid="dz-bottom-empty" aria-hidden>
      {layout.xs.map((x) => (
        <rect key={x} className="dz-table-slot" x={x} y={ZONES.bottom.y} width={BOTTOM_CARD.width} height={BOTTOM_CARD.height} rx={BOTTOM_CARD.width * 0.1} />
      ))}
    </g>
  );
}

function PassPill(): ReactNode {
  const { x, y, width, height } = ZONES.pill;
  return (
    <g className="dz-table-pill" data-testid="dz-advice-pass">
      <rect x={x} y={y} width={width} height={height} rx={height / 2} filter="url(#dz-table-glow)" fill={AMBER} fillOpacity={0.12} stroke={AMBER} />
      <text x={x + width / 2} y={y + height / 2} textAnchor="middle" dominantBaseline="central" fill={AMBER}>
        不出
      </text>
    </g>
  );
}

/** 上家与下家出牌区中间的 ⇄：交换两家。 */
function SwapSides({ onSwap }: { onSwap: () => void }): ReactNode {
  const x = (ZONES.played.up.x + ZONES.played.up.width + ZONES.played.down.x) / 2;
  const y = ZONES.played.up.y + PLAYED_CARD.height / 2;
  return (
    <g
      className="dz-table-swap"
      role="button"
      tabIndex={0}
      aria-label="交换上家下家"
      onClick={onSwap}
      onKeyDown={(event: KeyboardEvent<SVGGElement>) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          onSwap();
        }
      }}
    >
      <circle cx={x} cy={y} r={15} />
      <path d={`M${x - 7},${y - 3} H${x + 7} M${x + 3},${y - 7} L${x + 7},${y - 3} L${x + 3},${y + 1} M${x + 7},${y + 4} H${x - 7} M${x - 3},${y} L${x - 7},${y + 4} L${x - 3},${y + 8}`} />
    </g>
  );
}
export function TableView({
  hand,
  bottom,
  played,
  passed,
  remaining,
  landlord,
  turn,
  advice,
  unseen,
  onChooseLandlord,
  onSwapSides,
}: TableViewProps): ReactNode {
  const active = remaining !== null;
  // 拖动换位：在一个座位上按下、在另一个座位上松开（上家 ↔ 下家）。
  const dragging = useRef<Seat | null>(null);
  const dragStart = onSwapSides ? (seat: Seat): void => { dragging.current = seat === 'self' ? null : seat; } : undefined;
  const drop = onSwapSides
    ? (seat: Seat): void => {
        const from = dragging.current;
        dragging.current = null;
        if (from && seat !== 'self' && from !== seat) onSwapSides();
      }
    : undefined;
  return (
    <svg
      className="dz-table"
      data-testid="dz-table"
      aria-label="牌桌"
      viewBox={`0 0 ${VIEW_W} ${VIEW_H}`}
      width="100%"
      height="100%"
      preserveAspectRatio="xMidYMid meet"
      onPointerUp={() => {
        dragging.current = null;
      }}
    >
      <TableDefs />
      <Frame />
      <Chips unseen={unseen} />
      <BottomCards bottom={bottom} />
      {SEATS.map((seat) => (
        <g key={seat}>
          <SeatBadge
            seat={seat}
            rect={ZONES.badge[seat]}
            landlord={landlord}
            remaining={remaining ? remaining[seat] : null}
            turn={active && turn === seat}
            onChooseLandlord={onChooseLandlord}
            onDragStart={seat === 'self' ? undefined : dragStart}
            onDrop={seat === 'self' ? undefined : drop}
          />
          <PlayedZone seat={seat} cards={played[seat]} passed={passed[seat]} turn={active && turn === seat} />
        </g>
      ))}
      {onSwapSides ? <SwapSides onSwap={onSwapSides} /> : null}
      {advice !== null && advice.length === 0 ? <PassPill /> : null}
      <CardRow cards={hand} area={ZONES.hand} size={HAND_CARD} advice={advice} testId="dz-hand" />
    </svg>
  );
}

