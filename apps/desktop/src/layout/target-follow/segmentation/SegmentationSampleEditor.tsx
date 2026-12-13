import { useRef, useState, type PointerEvent } from 'react';
import { Check, X } from 'lucide-react';
import type { SegmentationRect } from '@/lib/rpc/segmentation';
import { regionPointer, type RegionPoint } from '../depth/depth-region-geometry';
import { VIEWPORT_TOOL_BUTTON } from '@/layout/shell/viewport-tool-style';

export interface SegmentationSampleImage { image: string; width: number; height: number }
import { segmentationSampleRect } from './segmentation-sample-geometry';

/** Frozen image and SVG share object-contain geometry; letterbox drags are ignored. */
export function SegmentationSampleEditor({ source, onSave, onClose, exclusion = false, regions = [] }: { source: SegmentationSampleImage; onSave: (rect: SegmentationRect) => void; onClose: () => void; exclusion?: boolean; regions?: SegmentationRect[] }) {
  const svg = useRef<SVGSVGElement>(null);
  const gesture = useRef<{ id: number; start: RegionPoint } | null>(null);
  const [rect, setRect] = useState<SegmentationRect | null>(null);
  const point = (event: PointerEvent<SVGSVGElement>, clamp = false) => svg.current ? regionPointer(event.clientX, event.clientY, svg.current.getBoundingClientRect(), source.width, source.height, clamp) : null;
  function move(event: PointerEvent<SVGSVGElement>) {
    const current = gesture.current, end = point(event, true);
    if (current && current.id === event.pointerId && end) setRect(segmentationSampleRect(current.start, end, source.width, source.height));
  }
  const stop = (event: { stopPropagation(): void }) => event.stopPropagation();
  return <div className="absolute inset-0 z-30 bg-canvas" role="region" aria-label={exclusion ? '分割屏蔽区域框选' : '分割样本框选'} onPointerDown={stop} onClick={stop} onWheel={stop} onKeyDown={event => { event.stopPropagation(); if (event.key === 'Escape') onClose(); }}>
    <img src={source.image} alt="冻结样本画面" draggable={false} className="pointer-events-none absolute inset-0 size-full object-contain" />
    <svg ref={svg} viewBox={`0 0 ${source.width} ${source.height}`} preserveAspectRatio="xMidYMid meet" aria-label="分割样本选区" className="absolute inset-0 size-full cursor-crosshair" style={{ touchAction: 'none' }}
      onPointerDown={event => {
        if (event.button !== 0 || event.isPrimary === false) return;
        const start = point(event); if (!start) return;
        event.preventDefault(); setRect(null); gesture.current = { id: event.pointerId, start }; svg.current?.setPointerCapture?.(event.pointerId);
      }} onPointerMove={move} onPointerUp={event => { move(event); gesture.current = null; if (svg.current?.hasPointerCapture?.(event.pointerId)) svg.current.releasePointerCapture(event.pointerId); }}
      onPointerCancel={() => { gesture.current = null; setRect(null); }} onLostPointerCapture={() => { gesture.current = null; }}>
      {regions.map((region, index) => <rect key={index} x={region[0] * source.width} y={region[1] * source.height} width={region[2] * source.width} height={region[3] * source.height} fill="black" fillOpacity={.55} stroke="var(--brand)" strokeDasharray="4 3" vectorEffect="non-scaling-stroke" />)}
      {rect && <rect x={rect[0] * source.width} y={rect[1] * source.height} width={rect[2] * source.width} height={rect[3] * source.height} fill="none" stroke="var(--brand)" strokeWidth={1} strokeDasharray="4 3" vectorEffect="non-scaling-stroke" />}
    </svg>
    <div className="absolute right-2 top-2 flex items-center gap-1 border border-line bg-panel p-1 text-badge text-dim"><span className="px-1">{exclusion ? '屏蔽区域' : '样本'}</span><button type="button" aria-label={exclusion ? '添加屏蔽区域' : '保存分割样本'} disabled={!rect} className={VIEWPORT_TOOL_BUTTON} onClick={() => { if (rect) { onSave(rect); if (exclusion) setRect(null); } }}><Check aria-hidden="true" /></button><button type="button" aria-label="取消分割框选" className={VIEWPORT_TOOL_BUTTON} onClick={onClose}><X aria-hidden="true" /></button></div>
  </div>;
}
