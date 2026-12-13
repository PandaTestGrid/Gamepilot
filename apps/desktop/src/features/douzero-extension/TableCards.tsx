/** 牌桌的 SVG 基础件：共用渐变/发光、单张全息牌、一行牌（带推荐抬起）。 */
import { memo, type ReactNode } from 'react';

import {
  RAISE_RATIO,
  adviceIndices,
  isJoker,
  rankCenter,
  rankGlyph,
  rankLabel,
  rowLayout,
  sameCards,
  sortDescending,
  type CardSize,
  type Rect,
  type RowAlign,
} from './table-layout';

export const TEAL = '#2de2c8';
export const AMBER = '#ffd166';
export const CORAL = '#ff6b6b';

/** 渐变、发光：整张 SVG 共用。 */
export function TableDefs(): ReactNode {
  return (
    <defs>
      <linearGradient id="dz-table-card-fill" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stopColor={TEAL} stopOpacity="0.2" />
        <stop offset="1" stopColor={TEAL} stopOpacity="0.04" />
      </linearGradient>
      <linearGradient id="dz-table-card-fill-amber" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stopColor={AMBER} stopOpacity="0.28" />
        <stop offset="1" stopColor={AMBER} stopOpacity="0.06" />
      </linearGradient>
      <linearGradient id="dz-table-card-fill-coral" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stopColor={CORAL} stopOpacity="0.24" />
        <stop offset="1" stopColor={CORAL} stopOpacity="0.05" />
      </linearGradient>
      <filter id="dz-table-neon" x="-30%" y="-30%" width="160%" height="160%">
        <feGaussianBlur in="SourceGraphic" stdDeviation="1.6" result="blur" />
        <feMerge>
          <feMergeNode in="blur" />
          <feMergeNode in="SourceGraphic" />
        </feMerge>
      </filter>
      <filter id="dz-table-glow" x="-40%" y="-40%" width="180%" height="180%">
        <feDropShadow dx="0" dy="0" stdDeviation="3.5" floodColor={AMBER} floodOpacity="0.9" />
      </filter>
      <filter id="dz-table-glow-mint" x="-40%" y="-40%" width="180%" height="180%">
        <feDropShadow dx="0" dy="0" stdDeviation="4" floodColor="#8affdf" floodOpacity="0.85" />
      </filter>
    </defs>
  );
}

export type CardTone = 'normal' | 'recommended';

export interface CardProps {
  rank: number;
  x: number;
  y: number;
  size: CardSize;
  /** 被右边的牌盖住后仍能看到的宽度（最后一张是整张牌宽）。 */
  visible?: number;
  tone?: CardTone;
  testId?: string;
}

/** 单张全息牌：圆角矩形、渐变填充、左上和居中的点数；王为珊瑚红，居中竖排「小王/大王」。 */
export const Card = memo(function Card({ rank, x, y, size, visible, tone = 'normal', testId }: CardProps): ReactNode {
  const { width, height } = size;
  const joker = isJoker(rank);
  const recommended = tone === 'recommended';
  const lift = recommended ? -height * RAISE_RATIO : 0;
  const glyph = rankGlyph(rank);
  const fill = recommended ? 'amber' : joker ? 'coral' : 'card';
  const cornerSize = height * (glyph.length > 1 ? 0.17 : 0.21);
  const shown = Math.min(width, visible ?? width);
  const centerSize = joker
    ? Math.min(height * 0.2, shown * 0.36)
    : Math.min(height * (rankCenter(rank).length > 1 ? 0.3 : 0.4), (shown * 0.8) / rankCenter(rank).length);
  return (
    <g
      className={`dz-table-card${joker ? ' is-joker' : ''}${recommended ? ' is-recommended' : ''}`}
      style={{ transform: `translate(${x}px, ${y + lift}px)` }}
      data-rank={rank}
      data-recommended={recommended ? 'true' : undefined}
      data-testid={testId}
      aria-label={rankLabel(rank)}
    >
      <rect className="dz-table-card-back" width={width} height={height} rx={width * 0.1} />
      <rect
        className="dz-table-card-sheet"
        width={width}
        height={height}
        rx={width * 0.1}
        fill={`url(#dz-table-card-fill${fill === 'card' ? '' : `-${fill}`})`}
      />
      <rect
        className="dz-table-card-edge"
        width={width}
        height={height}
        rx={width * 0.1}
        strokeWidth={Math.max(1, width * 0.028)}
        filter={recommended ? 'url(#dz-table-glow)' : 'url(#dz-table-neon)'}
      />
      <text className="dz-table-card-corner" x={width * 0.12} y={height * 0.1 + cornerSize * 0.5} fontSize={cornerSize} dominantBaseline="central">
        {glyph}
      </text>
      <text
        className="dz-table-card-center"
        x={shown / 2}
        y={height * 0.62}
        fontSize={centerSize}
        textAnchor="middle"
        dominantBaseline="central"
        writingMode={joker ? 'vertical-rl' : undefined}
      >
        {rankCenter(rank)}
      </text>
    </g>
  );
});

export interface CardRowProps {
  cards: readonly number[];
  area: Rect;
  size: CardSize;
  align?: RowAlign;
  preferredStep?: number;
  /** 推荐（建议）牌：按点数多重集从左边取。 */
  advice?: readonly number[] | null;
  testId: string;
  /** 是否按从大到小排序后再画（手牌/出牌）；底牌保持原顺序。 */
  sorted?: boolean;
}

function rowEqual(a: CardRowProps, b: CardRowProps): boolean {
  return (
    a.testId === b.testId &&
    a.size === b.size &&
    a.area === b.area &&
    a.align === b.align &&
    a.preferredStep === b.preferredStep &&
    a.sorted === b.sorted &&
    sameCards(a.cards, b.cards) &&
    sameCards(a.advice ?? [], b.advice ?? [])
  );
}

/** 一行牌：位置按数量自动压缩，key 用「点数 + 第几张」，只有内容变了才重绘。 */
export const CardRow = memo(function CardRow({
  cards,
  area,
  size,
  align,
  preferredStep,
  advice = null,
  testId,
  sorted = true,
}: CardRowProps): ReactNode {
  const order = sorted ? sortDescending(cards) : [...cards];
  const layout = rowLayout({
    count: order.length,
    cardWidth: size.width,
    available: area.width,
    origin: area.x,
    align,
    preferredStep,
  });
  const raised = new Set(adviceIndices(order, advice));
  const seen = new Map<number, number>();
  return (
    <g data-testid={testId}>
      {order.map((rank, index) => {
        const nth = seen.get(rank) ?? 0;
        seen.set(rank, nth + 1);
        return (
          <Card
            key={`${rank}-${nth}`}
            rank={rank}
            x={layout.xs[index] ?? area.x}
            y={area.y}
            size={size}
            visible={index === order.length - 1 ? size.width : layout.step}
            tone={raised.has(index) ? 'recommended' : 'normal'}
          />
        );
      })}
    </g>
  );
}, rowEqual);
