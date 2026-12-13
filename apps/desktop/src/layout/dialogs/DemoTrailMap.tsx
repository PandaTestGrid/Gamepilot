/** 录制/回放时的 2D 走位轨迹（输入方向积分，不是真实坐标）。 */
import { type ReactNode, useMemo } from 'react';

import { fitTrail, integrateTrail, type TrailVector } from '@/lib/ai/demo-trail';

interface DemoTrailMapProps {
  readonly vectors: readonly TrailVector[];
  readonly width?: number;
  readonly height?: number;
  /** 已回放的采样数；白线保留完整路线，彩色线显示已经走过的部分。 */
  readonly playedSamples?: number;
}

export function DemoTrailMap({
  vectors,
  width = 168,
  height = 112,
  playedSamples,
}: DemoTrailMapProps): ReactNode {
  const fitted = useMemo(() => fitTrail(integrateTrail(vectors), width, height), [vectors, width, height]);
  const points =
    playedSamples === undefined
      ? fitted.points
      : fitted.points.slice(0, Math.max(0, Math.min(vectors.length, playedSamples)) + 1);
  const last = points.at(-1);
  const polyline = points.map((point) => `${point.x.toFixed(1)},${point.y.toFixed(1)}`).join(' ');
  const fullPolyline = fitted.points.map((point) => `${point.x.toFixed(1)},${point.y.toFixed(1)}`).join(' ');
  return (
    <svg
      data-testid="demo-trail-map"
      viewBox={fitted.viewBox}
      width={width}
      height={height}
      role="img"
      aria-label="走位轨迹"
      className="rounded-sm border border-line bg-canvas"
    >
      {playedSamples !== undefined && fullPolyline ? (
        <polyline
          data-testid="demo-trail-original"
          points={fullPolyline}
          fill="none"
          stroke="white"
          strokeWidth={1.5}
        />
      ) : null}
      {polyline ? (
        <polyline
          data-testid="demo-trail-progress"
          points={polyline}
          fill="none"
          stroke="currentColor"
          strokeWidth={1.5}
          className="text-brand"
        />
      ) : null}
      {points[0] ? <circle cx={points[0].x} cy={points[0].y} r={2.5} className="fill-faint" /> : null}
      {last && (playedSamples !== undefined || points.length > 1) ? (
        <circle data-testid="demo-trail-position" cx={last.x} cy={last.y} r={3} className="fill-failed" />
      ) : null}
    </svg>
  );
}
