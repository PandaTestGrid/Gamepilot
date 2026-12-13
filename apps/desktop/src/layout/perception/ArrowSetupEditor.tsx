/** Guided setup for a tightly cropped arrow: click its tip; optionally adjust the bounds. */
import { useLayoutEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react';
import type { PerceptionSampleDraft } from '@/lib/rpc/nav-perception';
import { arrowReferenceDirection, polygonCentroid } from './arrow-reference-geometry';
import { imagePoint, INITIAL_VIEW, polygonError, rectangle, type Point } from './annotation-geometry';

export interface ArrowSetupEditorProps {
  readonly image: string;
  readonly width: number;
  readonly height: number;
  readonly onSave: (draft: PerceptionSampleDraft) => void;
  readonly onCancel: () => void;
}
const TOOL = 'h-6 shrink-0 rounded-sm px-1.5 text-badge text-dim hover:bg-active hover:text-fg focus-visible:outline-1 focus-visible:outline-brand disabled:cursor-not-allowed disabled:opacity-40';
const PRIMARY = 'flex h-6 min-w-0 flex-1 items-center justify-center rounded-sm border border-brand bg-raised px-2 text-badge text-brand enabled:hover:bg-active focus-visible:outline-1 focus-visible:outline-brand disabled:cursor-not-allowed disabled:opacity-40';
export function ArrowSetupEditor(props: ArrowSetupEditorProps): ReactNode {
  return <ArrowSetupSession key={`${props.image}:${props.width}:${props.height}`} {...props} />;
}
function ArrowSetupSession({ image, width, height, onSave, onCancel }: ArrowSetupEditorProps): ReactNode {
  const canvas = useRef<SVGSVGElement>(null);
  const [fitScale, setFitScale] = useState(1);
  useLayoutEffect(() => {
    const surface = canvas.current;
    if (!surface) return;
    const measure = (): void => {
      const rect = surface.getBoundingClientRect();
      const scale = Math.min(rect.width / width, rect.height / height);
      if (Number.isFinite(scale) && scale > 0) setFitScale(scale);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(surface);
    return () => observer.disconnect();
  }, [width, height]);
  const gesture = useRef<{ id: number; start: Point } | null>(null);
  const submitted = useRef(false);
  const [load, setLoad] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [polygon, setPolygon] = useState<readonly Point[]>([]);
  const [closed, setClosed] = useState(false);
  const [tool, setTool] = useState<'rectangle' | 'polygon' | 'direction'>('rectangle');
  const [hover, setHover] = useState<Point | null>(null);
  const [tip, setTip] = useState<Point | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const validSource = Boolean(image) && Number.isInteger(width) && Number.isInteger(height) && width > 1 && height > 1;
  const center = closed ? polygonCentroid(polygon) : null;
  const ready = validSource && load === 'ready' && !done;
  const point = (event: PointerEvent<SVGSVGElement>, bounded = false): Point | null => {
    const rect = canvas.current?.getBoundingClientRect();
    return rect ? imagePoint([event.clientX, event.clientY], rect, width, height, INITIAL_VIEW, bounded) : null;
  };
  const direction = (() => {
    if (!closed || !center || !tip) return null;
    try { return arrowReferenceDirection(polygon, center, tip, width, height); }
    catch { return null; }
  })();
  const chooseTip = (next: Point): void => {
    try { arrowReferenceDirection(polygon, center, next, width, height); setTip(next); setError(null); }
    catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      setTip(null); setError(message.includes('方向线过短') ? '请点击离中心更远的箭头尖端' : message);
    }
  };
  const reset = (): void => {
    gesture.current = null; setPolygon([]); setClosed(false); setTip(null); setHover(null); setError(null); setTool('rectangle');
  };
  const closePolygon = (): void => {
    if (!ready || closed || tool !== 'polygon') return;
    const invalid = polygonError(polygon, width, height);
    if (invalid) { setError(invalid); return; }
    setClosed(true); setTip(null); setHover(null); setTool('direction'); setError(null);
  };
  const save = (): void => {
    if (!ready || !direction || submitted.current || gesture.current) return;
    submitted.current = true; setDone(true);
    onSave({ image, width, height, polygon, center: direction.center, tip: direction.tip });
  };
  const pointerDown = (event: PointerEvent<SVGSVGElement>): void => {
    if (!ready || event.button !== 0 || gesture.current) return;
    const start = point(event);
    if (!start) return;
    event.preventDefault(); event.currentTarget.focus();
    if (tool === 'direction') { if (closed) chooseTip(start); return; }
    if (tool === 'polygon') {
      // A native double click delivers a second pointerdown; do not append it.
      if (event.detail > 1) return;
      const first = polygon[0];
      const rect = event.currentTarget.getBoundingClientRect();
      const scale = Math.min(rect.width / width, rect.height / height);
      if (first && polygon.length >= 3 && Math.hypot((first[0] - start[0]) * width * scale, (first[1] - start[1]) * height * scale) <= 6) { closePolygon(); return; }
      if (polygon.length >= 128) { setError('顶点不能超过128个'); return; }
      const previous = polygon.at(-1);
      if (previous && Math.hypot((previous[0] - start[0]) * width, (previous[1] - start[1]) * height) < 1) return;
      setPolygon([...polygon, start]); setClosed(false); setTip(null); setError(null); return;
    }
    gesture.current = { id: event.pointerId, start };
    event.currentTarget.setPointerCapture?.(event.pointerId);
    setPolygon(rectangle(start, start)); setError(null);
  };
  const finish = (event: PointerEvent<SVGSVGElement>, cancel = false): void => {
    const current = gesture.current;
    if (!current || current.id !== event.pointerId) return;
    gesture.current = null;
    if (cancel) { setPolygon([]); return; }
    const end = point(event, true);
    if (!end) { setPolygon([]); return; }
    const next = rectangle(current.start, end);
    const invalid = polygonError(next, width, height);
    if (invalid) { setPolygon([]); setError(invalid); return; }
    setPolygon(next); setClosed(true); setTip(null); setError(null); setTool('direction');
  };
  const source = image.startsWith('data:') ? image : `data:image/png;base64,${image}`;
  const issue = !validSource ? '图像尺寸无效' : load === 'failed' ? '图像加载失败，请取消后重新截取' : error;
  return <section aria-label="箭头方向设置" className="flex h-full min-h-0 min-w-0 flex-col bg-canvas text-badge text-fg" onKeyDown={event => {
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); if (closed || polygon.length) reset(); else onCancel(); }
    if (ready && tool === 'polygon' && !closed && (event.key === 'Backspace' || event.key === 'Delete')) {
      event.preventDefault(); event.stopPropagation(); setPolygon(points => points.slice(0, -1)); setError(null);
    }
    if (event.key === 'Enter') { event.preventDefault(); event.stopPropagation(); if (tool === 'polygon' && !closed) closePolygon(); else save(); }
    if (ready && closed && tip && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) {
      event.preventDefault(); event.stopPropagation();
      const x = tip[0] + (event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0) / (width - 1);
      const y = tip[1] + (event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0) / (height - 1);
      chooseTip([Math.max(0, Math.min(1, x)), Math.max(0, Math.min(1, y))]);
    }
  }}>
    <div className="flex h-6 shrink-0 items-center border-y border-line bg-raised px-2 text-dim" role="status">
      {!validSource ? '图像无效' : load === 'loading' ? '正在加载画面' : closed ? '点击箭头尖端' : tool === 'polygon' ? '沿箭头点击，双击或 Enter 闭合' : '拖动框选箭头'}
    </div>
    <svg ref={canvas} role="application" aria-label="箭头设置画面" tabIndex={0} viewBox={`0 0 ${validSource ? width : 1} ${validSource ? height : 1}`} preserveAspectRatio="xMidYMid meet"
      className="min-h-0 w-full flex-1 bg-canvas outline-none focus-visible:outline-1 focus-visible:outline-brand" style={{ cursor: ready ? 'crosshair' : 'default', touchAction: 'none' }}
      onPointerDown={pointerDown} onPointerMove={event => {
        if (ready && tool === 'polygon' && !closed) setHover(point(event));
        const current = gesture.current;
        if (!current || current.id !== event.pointerId) return;
        const end = point(event, true); if (end) setPolygon(rectangle(current.start, end));
      }} onPointerLeave={() => setHover(null)} onDoubleClick={event => { event.preventDefault(); if (tool === 'polygon' && !closed) closePolygon(); }} onPointerUp={event => finish(event)} onPointerCancel={event => finish(event, true)} onLostPointerCapture={event => finish(event, true)}>
      {validSource ? <image href={source} width={width} height={height} onLoad={() => setLoad('ready')} onError={() => setLoad('failed')} /> : null}
      {polygon.length ? <>
        {closed || tool === 'rectangle' ? <polygon data-testid="arrow-setup-mask" points={polygon.map(([x, y]) => `${x * width},${y * height}`).join(' ')} fill="var(--brand)" fillOpacity={0.14} stroke="var(--brand)" strokeDasharray="4 3" strokeWidth={1.5} vectorEffect="non-scaling-stroke" pointerEvents="none" /> : <polyline data-testid="arrow-setup-outline" points={polygon.map(([x, y]) => `${x * width},${y * height}`).join(' ')} fill="none" stroke="var(--brand)" strokeWidth={1.5} vectorEffect="non-scaling-stroke" pointerEvents="none" />}
        {!closed && tool === 'polygon' && hover ? <line data-testid="arrow-setup-rubberband" x1={polygon.at(-1)![0] * width} y1={polygon.at(-1)![1] * height} x2={hover[0] * width} y2={hover[1] * height} stroke="var(--brand)" strokeDasharray="4 3" vectorEffect="non-scaling-stroke" pointerEvents="none" /> : null}
        {!closed ? polygon.map(([x, y], index) => <circle key={index} data-testid="arrow-setup-vertex" cx={x * width} cy={y * height} r={(index === 0 && tool === 'polygon' ? 4 : 3) / fitScale} fill="var(--brand)" stroke="var(--bg-canvas)" vectorEffect="non-scaling-stroke" pointerEvents="none" />) : null}
      </> : null}
      {center && tip && direction ? <g stroke="var(--brand)" fill="var(--brand)" pointerEvents="none">
        <line data-testid="arrow-setup-direction" x1={center[0] * width} y1={center[1] * height} x2={tip[0] * width} y2={tip[1] * height} strokeWidth={2} vectorEffect="non-scaling-stroke" />

        <circle cx={tip[0] * width} cy={tip[1] * height} r={4 / fitScale} vectorEffect="non-scaling-stroke" />
      </g> : null}
      {closed && center ? <g data-testid="arrow-setup-center" aria-label="选区中心" transform={`translate(${center[0] * width} ${center[1] * height})`} pointerEvents="none">
        <circle r={4 / fitScale} fill="var(--bg-canvas)" stroke="white" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
        <path d={`M ${-7 / fitScale} 0 H ${7 / fitScale} M 0 ${-7 / fitScale} V ${7 / fitScale}`} fill="none" stroke="var(--brand)" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
        <text x={9 / fitScale} y={-7 / fitScale} fontSize={10 / fitScale} fill="white" stroke="var(--bg-canvas)" strokeWidth={2.5 / fitScale} paintOrder="stroke">中心</text>
      </g> : null}
    </svg>
    <div role="toolbar" aria-label="箭头标注工具" className="flex shrink-0 items-center gap-1 bg-canvas px-2 py-1">
      <div className="inline-flex h-5 overflow-hidden rounded-sm border border-line">
        {(['rectangle', 'polygon', 'direction'] as const).map((value, index) => <button type="button" key={value} className={`h-5 shrink-0 border-r border-line px-1.5 text-badge text-dim last:border-r-0 hover:bg-active hover:text-fg focus-visible:outline-1 focus-visible:outline-brand disabled:cursor-not-allowed disabled:opacity-40 ${tool === value ? 'bg-raised text-brand' : ''}`} aria-pressed={tool === value} disabled={!ready || (value === 'direction' && !closed)} onClick={() => {
          if (value === 'direction') { setTool(value); return; }
          gesture.current = null; setTool(value); setPolygon([]); setClosed(false); setTip(null); setHover(null); setError(null);
        }}>{['矩形', '多边形', '方向'][index]}</button>)}
      </div>
      {tool === 'polygon' && !closed ? <button type="button" className="h-5 rounded-sm border border-line px-1.5 text-badge text-dim hover:bg-active focus-visible:outline-1 focus-visible:outline-brand disabled:opacity-40" disabled={!ready || polygon.length < 3} onClick={closePolygon}>闭合</button> : null}
    </div>
    {issue ? <span role="alert" className="shrink-0 px-2 py-1 text-failed">{issue}</span> : null}
    <footer className="flex shrink-0 items-center gap-1 border-t border-line bg-canvas px-2 py-1">
      <button type="button" className={TOOL} onClick={onCancel}>取消</button>
      <button type="button" className={PRIMARY} disabled={!ready || !direction} onClick={save}>确认并测试</button>
    </footer>
  </section>;
}
