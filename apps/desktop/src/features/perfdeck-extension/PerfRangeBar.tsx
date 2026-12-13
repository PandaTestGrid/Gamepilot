import { useRef, type PointerEvent } from 'react';
import { PLOT_INSET_LEFT, PLOT_INSET_RIGHT } from './chart-layout';
import {
  centerRange,
  dragRange,
  formatTime,
  toZoom,
  type DragMode,
  type XRange,
  type ZoomState,
} from './chart-logic';

/**
 * Shared zoom window. The track sits exactly over the charts' plot area, so its edges and the
 * time axis below line up. Drag the body to pan, the grips to resize, double-click to reset.
 */
export function PerfRangeBar({
  domain,
  range,
  onChange,
}: {
  domain: XRange;
  range: XRange | null;
  onChange: (zoom: ZoomState | null) => void;
}) {
  const track = useRef<HTMLDivElement>(null);
  const drag = useRef<{ mode: DragMode; startX: number; start: XRange } | null>(null);
  const span = Math.max(domain[1] - domain[0], 1);
  const view: XRange = range ?? domain;
  const left = ((view[0] - domain[0]) / span) * 100;
  const width = ((view[1] - view[0]) / span) * 100;

  const secondsPerPixel = (): number => span / Math.max(track.current?.getBoundingClientRect().width ?? 1, 1);

  const begin = (event: PointerEvent<HTMLElement>) => {
    event.stopPropagation();
    const mode = event.currentTarget.dataset.mode as DragMode;
    drag.current = { mode, startX: event.clientX, start: view };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };

  const move = (event: PointerEvent<HTMLElement>) => {
    const active = drag.current;
    if (!active) return;
    const next = dragRange(active.mode, active.start, (event.clientX - active.startX) * secondsPerPixel(), domain);
    onChange(toZoom(next, domain));
  };

  const end = (event: PointerEvent<HTMLElement>) => {
    drag.current = null;
    event.currentTarget.releasePointerCapture?.(event.pointerId);
  };

  const jump = (event: PointerEvent<HTMLElement>) => {
    const box = track.current?.getBoundingClientRect();
    if (!box || event.target !== event.currentTarget) return;
    const center = domain[0] + ((event.clientX - box.left) / Math.max(box.width, 1)) * span;
    onChange(toZoom(centerRange(view, center, domain), domain));
  };

  const grip = 'absolute inset-y-0 z-10 flex w-2.5 cursor-ew-resize touch-none items-center justify-center';
  const bar = 'h-3 w-0.5 rounded-full bg-fg/80';

  return (
    <div className="flex items-center px-2 py-1.5 text-badge text-faint" aria-label="缩放范围">
      <div className="shrink-0 pr-2 text-right" style={{ width: PLOT_INSET_LEFT }}>
        {range ? (
          <button type="button" className="text-dim hover:text-fg" onClick={() => onChange(null)}>
            全程
          </button>
        ) : (
          <span>范围</span>
        )}
      </div>
      <div
        ref={track}
        className="relative h-5 min-w-0 flex-1 cursor-pointer rounded-sm border border-line bg-panel"
        onPointerDown={jump}
        onDoubleClick={() => onChange(null)}
      >
        <div
          role="slider"
          aria-label="拖动平移"
          aria-valuemin={domain[0]}
          aria-valuemax={domain[1]}
          aria-valuenow={view[0]}
          className="absolute inset-y-0 cursor-grab touch-none rounded-sm bg-brand/20 ring-1 ring-brand/70 active:cursor-grabbing"
          style={{ left: `${left}%`, width: `${width}%` }}
          data-mode="move"
          onPointerDown={begin}
          onPointerMove={move}
          onPointerUp={end}
          onPointerCancel={end}
        >
          <span
            aria-label="调整起点"
            className={`${grip} -left-1`}
            data-mode="left"
            onPointerDown={begin}
            onPointerMove={move}
            onPointerUp={end}
            onPointerCancel={end}
          >
            <i className={bar} />
          </span>
          <span
            aria-label="调整终点"
            className={`${grip} -right-1`}
            data-mode="right"
            onPointerDown={begin}
            onPointerMove={move}
            onPointerUp={end}
            onPointerCancel={end}
          >
            <i className={bar} />
          </span>
          <span className="pointer-events-none absolute inset-0 flex items-center justify-center text-[10px] tabular-nums text-fg/70">
            {formatTime(view[0])} – {formatTime(view[1])}
          </span>
        </div>
      </div>
      <div className="shrink-0" style={{ width: PLOT_INSET_RIGHT }} />
    </div>
  );
}
