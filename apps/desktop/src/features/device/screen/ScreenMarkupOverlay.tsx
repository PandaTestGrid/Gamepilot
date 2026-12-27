/** Freehand annotations over the live screen: the same strokes are composited into duplex frames. */
import { useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent, ReactNode } from 'react';

import { markupPath, type MarkupPoint, type ScreenMarkupStroke } from '@/lib/device/screen-markup';
import type { Box } from '@/lib/flow/canvas';
import { useScreenMarkupStore } from '@/stores/screenMarkup.store';
import { useScreenMarkupHotkeys } from './use-screen-markup-hotkeys';

const EMPTY_STROKES: readonly ScreenMarkupStroke[] = [];
let strokeSequence = 0;

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function StrokeShape({
  points,
  width,
  height,
}: {
  readonly points: readonly MarkupPoint[];
  readonly width: number;
  readonly height: number;
}): ReactNode {
  if (!points.length) return null;
  const scale = (point: MarkupPoint): MarkupPoint => [point[0] * width, point[1] * height];
  if (points.length === 1) {
    const point = points[0];
    if (!point) return null;
    const [x, y] = scale(point);
    return (
      <>
        <circle cx={x} cy={y} r={5} fill="rgba(255,255,255,0.92)" />
        <circle cx={x} cy={y} r={3.2} fill="#ff3b30" />
      </>
    );
  }
  const d = markupPath(points.map(scale));
  return (
    <>
      <path d={d} fill="none" stroke="rgba(255,255,255,0.92)" strokeWidth={6} strokeLinecap="round" strokeLinejoin="round" />
      <path d={d} fill="none" stroke="#ff3b30" strokeWidth={3} strokeLinecap="round" strokeLinejoin="round" />
    </>
  );
}

export function ScreenMarkupOverlay({
  deviceId,
  imageBox,
}: {
  readonly deviceId: string;
  readonly imageBox: Box | null;
}): ReactNode {
  const enabled = useScreenMarkupStore((state) => state.enabled);
  const strokes = useScreenMarkupStore((state) => state.strokes[deviceId] ?? EMPTY_STROKES);
  const addStroke = useScreenMarkupStore((state) => state.addStroke);
  const [active, setActive] = useState<{ readonly deviceId: string; readonly points: readonly MarkupPoint[] } | null>(null);
  const activeRef = useRef<MarkupPoint[]>([]);
  const drawingRef = useRef(false);

  useScreenMarkupHotkeys(deviceId);

  const pointFromEvent = (event: ReactPointerEvent<HTMLDivElement>): MarkupPoint => {
    const rect = event.currentTarget.getBoundingClientRect();
    return [
      clamp01((event.clientX - rect.left) / Math.max(1, rect.width)),
      clamp01((event.clientY - rect.top) / Math.max(1, rect.height)),
    ];
  };

  const stop = (event: ReactPointerEvent<HTMLDivElement>): void => {
    event.stopPropagation();
    event.preventDefault();
  };

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (!enabled) return;
    stop(event);
    if (event.button !== 0) return;
    drawingRef.current = true;
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // 某些 WebView 不支持指针捕获；离开再加起来也不影响落笔。
    }
    const point = pointFromEvent(event);
    activeRef.current = [point];
    setActive({ deviceId, points: [point] });
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (!enabled || !drawingRef.current) return;
    stop(event);
    const point = pointFromEvent(event);
    const previous = activeRef.current[activeRef.current.length - 1];
    if (previous && Math.hypot(point[0] - previous[0], point[1] - previous[1]) < 0.0015) return;
    activeRef.current = [...activeRef.current, point];
    setActive({ deviceId, points: activeRef.current });
  };

  const finish = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (!enabled || !drawingRef.current) return;
    stop(event);
    drawingRef.current = false;
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      // 同上：没有捕获时忽略。
    }
    const points = activeRef.current;
    if (points.length) {
      addStroke(deviceId, { id: `markup-${++strokeSequence}`, points });
    }
    activeRef.current = [];
    setActive(null);
  };

  const cancel = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (!drawingRef.current) return;
    stop(event);
    drawingRef.current = false;
    activeRef.current = [];
    setActive(null);
  };

  if (!imageBox) return null;
  const strokeList: readonly ScreenMarkupStroke[] = active && active.deviceId === deviceId && enabled
    ? [...strokes, { id: 'active', points: active.points }]
    : strokes;

  return (
    <div
      data-testid="screen-markup-layer"
      data-enabled={enabled ? 'true' : 'false'}
      aria-label="画面标注"
      className={`absolute z-[35] touch-none ${enabled ? 'pointer-events-auto cursor-crosshair' : 'pointer-events-none'}`}
      style={{
        left: imageBox.left,
        top: imageBox.top,
        width: imageBox.width,
        height: imageBox.height,
      }}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={finish}
      onPointerCancel={cancel}
    >
      <svg
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 h-full w-full overflow-visible"
        viewBox={`0 0 ${Math.max(1, imageBox.width)} ${Math.max(1, imageBox.height)}`}
        preserveAspectRatio="none"
      >
        {strokeList.map((stroke) => (
          <StrokeShape
            key={stroke.id}
            points={stroke.points}
            width={imageBox.width}
            height={imageBox.height}
          />
        ))}
      </svg>
    </div>
  );
}
