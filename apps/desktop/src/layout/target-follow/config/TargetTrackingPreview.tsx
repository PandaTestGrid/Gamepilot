import { useCallback, useEffect, useRef, useState } from 'react';
import type { NormRect } from '@/types';

export interface TargetTrackingObservation {
  readonly found: boolean;
  readonly score?: number;
  readonly reason?: string;
  readonly candidates?: readonly { readonly bbox: NormRect; readonly score: number }[];
  readonly secondScore?: number | null;
  readonly scoreGap?: number | null;
  readonly minScore?: number;
  readonly ambiguityMargin?: number;
  readonly frameIndex?: number;
  readonly frameWidth?: number;
  readonly frameHeight?: number;
  readonly frameTs?: number;
}

export interface TargetTrackingPreviewProps {
  readonly image: string;
  readonly overlayOnly?: boolean;
  readonly resolution?: readonly [number, number];
  readonly observation?: TargetTrackingObservation | null;
  readonly stale?: boolean;
  readonly excludeRegions?: readonly NormRect[];
  readonly editingExclusions?: boolean;
  readonly onAddExclusion?: (rect: NormRect) => void;
  readonly onCancelExclusion?: () => void;
}

function validBox(box: NormRect) {
  return box.length === 4 && box.every(Number.isFinite) && box[0] >= 0 && box[1] >= 0
    && box[2] > 0 && box[3] > 0 && box[0] + box[2] <= 1 && box[1] + box[3] <= 1;
}

export function TargetTrackingPreview({ image, observation, stale = false, excludeRegions = [], editingExclusions = false, onAddExclusion, onCancelExclusion, overlayOnly = false, resolution }: TargetTrackingPreviewProps) {
  const viewport = useRef<HTMLDivElement>(null);
  const editor = useRef<HTMLDivElement>(null);
  const drag = useRef<{ pointerId: number; x: number; y: number; element: HTMLDivElement } | null>(null);
  const [draft, setDraft] = useState<NormRect | null>(null);
  const cancelCallback = useRef(onCancelExclusion);
  useEffect(() => { cancelCallback.current = onCancelExclusion; }, [onCancelExclusion]);
  const cancelDraft = useCallback(() => {
    const active = drag.current;
    drag.current = null;
    if (active?.element.hasPointerCapture?.(active.pointerId)) active.element.releasePointerCapture(active.pointerId);
    setDraft(null);
  }, []);
  useEffect(() => {
    if (!editingExclusions) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopImmediatePropagation();
      cancelDraft();
      cancelCallback.current?.();
    };
    window.addEventListener('keydown', escape, true);
    return () => {
      window.removeEventListener('keydown', escape, true);
      cancelDraft();
    };
  }, [editingExclusions, cancelDraft]);
  const rectAt = (clientX: number, clientY: number): NormRect | null => {
    const start = drag.current;
    const bounds = editor.current?.getBoundingClientRect();
    if (!start || !bounds || bounds.width <= 0 || bounds.height <= 0) return null;
    const x = Math.max(0, Math.min(1, (clientX - bounds.left) / bounds.width));
    const y = Math.max(0, Math.min(1, (clientY - bounds.top) / bounds.height));
    return [Math.min(start.x, x), Math.min(start.y, y), Math.abs(x - start.x), Math.abs(y - start.y)];
  };
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [natural, setNatural] = useState({ image: '', width: 0, height: 0 });
  useEffect(() => {
    const element = viewport.current;
    if (!element) return;
    const measure = () => setSize({ width: element.clientWidth, height: element.clientHeight });
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const width = resolution?.[0] ?? (natural.image === image ? natural.width : observation?.frameWidth);
  const height = resolution?.[1] ?? (natural.image === image ? natural.height : observation?.frameHeight);
  const ratio = width && height && width > 0 && height > 0 ? width / height : null;
  const fittedWidth = ratio && size.width > 0 && size.height > 0 ? Math.min(size.width, size.height * ratio) : null;
  const candidates = stale ? [] : (observation?.candidates ?? [])
    .filter(candidate => validBox(candidate.bbox) && Number.isFinite(candidate.score) && candidate.score >= 0 && candidate.score <= 1)
    .slice().sort((a, b) => b.score - a.score);
  const matched = observation?.found === true;
  return <section aria-label="目标实时预览" className={overlayOnly ? "pointer-events-none absolute inset-0 flex min-h-0 min-w-0 flex-col" : "flex min-h-0 min-w-0 flex-1 flex-col bg-canvas"}>
    {!overlayOnly ? <div className="flex shrink-0 items-center gap-3 border-b border-line px-2 py-1 text-badge tabular-nums text-dim">
      <span role="status" className={stale || observation && !matched ? 'text-amber-400' : matched ? 'text-brand' : undefined}>{stale ? '检测已过期' : observation ? matched ? '已找到目标' : '未确认目标' : '等待检测'}</span>
      {!stale && observation?.frameIndex != null ? <span>帧 {observation.frameIndex}</span> : null}
    </div> : null}
    <div ref={viewport} data-testid="target-tracking-viewport" className="flex min-h-0 min-w-0 flex-1 items-center justify-center overflow-hidden">
      <div data-testid="target-tracking-image-fit" className="relative max-h-full max-w-full" style={{ aspectRatio: ratio ?? undefined, width: fittedWidth ?? '100%', height: fittedWidth && ratio ? fittedWidth / ratio : undefined }}>
        {!overlayOnly ? <img src={image.startsWith('data:') || image.startsWith('blob:') || /^https?:/.test(image) ? image : `data:image/png;base64,${image}`} alt="目标跟随实时画面" draggable={false} className="block h-full max-h-full w-full object-contain" onLoad={event => { const node = event.currentTarget; if (node.naturalWidth > 0 && node.naturalHeight > 0) setNatural({ image, width: node.naturalWidth, height: node.naturalHeight }); }} /> : null}
        {ratio ? <div className="pointer-events-none absolute inset-0" data-testid="target-tracking-overlay">
          {candidates.map((candidate, index) => <div key={`${candidate.bbox.join(',')}-${index}`} data-testid="target-tracking-candidate" className={`absolute border-2 ${matched && index === 0 ? 'border-brand text-brand' : 'border-dashed border-amber-400 text-amber-400'}`} style={{ left: `${candidate.bbox[0] * 100}%`, top: `${candidate.bbox[1] * 100}%`, width: `${candidate.bbox[2] * 100}%`, height: `${candidate.bbox[3] * 100}%` }}>
            <span className="absolute left-0 top-0 max-w-full whitespace-nowrap bg-canvas/90 px-1 text-badge tabular-nums">{matched && index === 0 ? '最佳' : `候选 ${index + 1}`} {candidate.score.toFixed(2)}</span>
          </div>)}
          {excludeRegions.map((rect, index) => validBox(rect) ? <div key={`${rect.join(',')}-${index}`} data-testid="target-tracking-exclusion" className="pointer-events-none absolute border border-dashed border-recovery bg-idle/25 text-recovery" style={{ left: `${rect[0] * 100}%`, top: `${rect[1] * 100}%`, width: `${rect[2] * 100}%`, height: `${rect[3] * 100}%` }}>
            <span className="absolute left-0 top-0 max-w-full whitespace-nowrap bg-canvas/90 px-1 text-badge tabular-nums">屏蔽 {index + 1}</span>
          </div> : null)}
        </div> : null}
        {ratio && editingExclusions ? <div ref={editor} data-testid="target-exclusion-editor" aria-label="框选屏蔽区域" className="pointer-events-auto absolute inset-0 cursor-crosshair touch-none select-none"
          onPointerDown={event => {
            event.preventDefault(); event.stopPropagation();
            if (event.button !== 0 || drag.current || excludeRegions.length >= 32) return;
            const bounds = event.currentTarget.getBoundingClientRect();
            if (bounds.width <= 0 || bounds.height <= 0 || event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) return;
            setDraft(null);
            drag.current = { pointerId: event.pointerId, x: (event.clientX - bounds.left) / bounds.width, y: (event.clientY - bounds.top) / bounds.height, element: event.currentTarget };
            event.currentTarget.setPointerCapture?.(event.pointerId);
          }}
          onPointerMove={event => { event.stopPropagation(); if (event.pointerId === drag.current?.pointerId) setDraft(rectAt(event.clientX, event.clientY)); }}
          onPointerUp={event => {
            event.preventDefault(); event.stopPropagation();
            if (event.pointerId !== drag.current?.pointerId) return;
            const rect = rectAt(event.clientX, event.clientY);
            const bounds = event.currentTarget.getBoundingClientRect();
            cancelDraft();
            if (rect && rect[2] * bounds.width >= 3 && rect[3] * bounds.height >= 3 && excludeRegions.length < 32) onAddExclusion?.(rect);
          }}
          onPointerCancel={event => { event.stopPropagation(); if (event.pointerId === drag.current?.pointerId) cancelDraft(); }}
          onLostPointerCapture={event => { if (event.pointerId === drag.current?.pointerId) cancelDraft(); }}
          onClick={event => { event.preventDefault(); event.stopPropagation(); }}
        >{draft ? <div data-testid="target-exclusion-draft" className="pointer-events-none absolute border border-dashed border-recovery bg-idle/25" style={{ left: `${draft[0] * 100}%`, top: `${draft[1] * 100}%`, width: `${draft[2] * 100}%`, height: `${draft[3] * 100}%` }} /> : null}</div> : null}
      </div>
    </div>
  </section>;
}
