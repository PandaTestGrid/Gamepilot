import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import type { AvoidanceConfig } from '@/lib/rpc/avoidance-types';
import { editDepthRegion, regionPointer, MIN_REGION_SPAN, type RegionAction, type RegionPoint, type MaskCorner } from './depth-region-geometry';

export type DepthRegionEditMode = 'roi' | 'mask' | null;
export interface DepthRegionEditorProps {
  config: AvoidanceConfig;
  onConfig: (config: AvoidanceConfig) => void;
  width: number;
  height: number;
  mode: DepthRegionEditMode;
  onDone?: () => void;
}
interface Gesture { id: number; action: RegionAction; start: RegionPoint; config: AvoidanceConfig; draft: AvoidanceConfig }

/** Local, transactional region editing only: no inference, RPC, or device input. */
export function DepthRegionEditor({ config, onConfig, width, height, mode, onDone }: DepthRegionEditorProps) {
  const svg = useRef<SVGSVGElement>(null);
  const gesture = useRef<Gesture | null>(null);
  const [draft, setDraft] = useState<{ config: AvoidanceConfig; mode: DepthRegionEditMode } | null>(null);
  const c = draft?.mode === mode ? draft.config : config;
  const active = mode !== null && width > 0 && height > 0;
  useEffect(() => { if (mode !== null) svg.current?.focus(); }, [mode]);
  useEffect(() => () => {
    gesture.current = null;
    setDraft(null);
  }, [mode, width, height, config]);
  const pointOf = (event: PointerEvent<SVGElement>, clamp = false) => svg.current ? regionPointer(event.clientX, event.clientY, svg.current.getBoundingClientRect(), width, height, clamp) : null;
  const stop = (event: { stopPropagation: () => void }) => event.stopPropagation();
  function begin(event: PointerEvent<SVGElement>, action: RegionAction) {
    event.stopPropagation();
    if (!active || gesture.current || event.button !== 0 || event.isPrimary === false) return;
    const point = pointOf(event);
    if (!point) return;
    event.preventDefault();
    svg.current?.focus();
    svg.current?.setPointerCapture?.(event.pointerId);
    gesture.current = { id: event.pointerId, action, start: point, config, draft: config };
  }
  function update(event: PointerEvent<SVGSVGElement>) {
    event.stopPropagation();
    const current = gesture.current;
    if (!current || current.id !== event.pointerId) return;
    const point = pointOf(event, true);
    if (!point || (current.action === 'draw' && point.x === current.start.x && point.y === current.start.y && current.draft === current.config)) return;
    current.draft = editDepthRegion(current.config, current.action, current.start, point);
    setDraft({ config: current.draft, mode });
  }
  function finish(event: PointerEvent<SVGSVGElement>, cancel = false) {
    event.stopPropagation();
    const current = gesture.current;
    if (!current || current.id !== event.pointerId) return;
    if (!cancel) update(event);
    gesture.current = null;
    setDraft(null);
    if (svg.current?.hasPointerCapture?.(event.pointerId)) svg.current.releasePointerCapture(event.pointerId);
    if (!cancel && current.draft !== current.config) onConfig(current.draft);
  }
  function key(event: KeyboardEvent<SVGElement>, action?: 'top' | 'bottom') {
    event.stopPropagation();
    if (mode === 'mask' && (event.key === 'Delete' || event.key === 'Backspace')) {
      event.preventDefault();
      const current = gesture.current;
      gesture.current = null;
      setDraft(null);
      if (current && svg.current?.hasPointerCapture?.(current.id)) svg.current.releasePointerCapture(current.id);
      if (config.maskEnabled !== false) onConfig({ ...config, maskEnabled: false });
    } else if (event.key === 'Escape') {
      event.preventDefault();
      const current = gesture.current;
      gesture.current = null;
      setDraft(null);
      if (current && svg.current?.hasPointerCapture?.(current.id)) svg.current.releasePointerCapture(current.id);
      else onDone?.();
    } else if (event.key === 'Enter') { event.preventDefault(); onDone?.(); }
    else if (action && ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) {
      event.preventDefault();
      const value = action === 'top' ? config.roiTop : config.roiBottom;
      const delta = (event.shiftKey ? .05 : .01) * (['ArrowUp', 'ArrowLeft'].includes(event.key) ? -1 : 1);
      const y = event.key === 'Home' ? 0 : event.key === 'End' ? 1 : value + delta;
      onConfig(editDepthRegion(config, action, { x: .5, y: value }, { x: .5, y }));
    }
  }
  const beginHandle = (event: PointerEvent<SVGGElement>) => begin(event, event.currentTarget.dataset.action as RegionAction);
  const keyHandle = (event: KeyboardEvent<SVGGElement>) => key(event, event.currentTarget.dataset.action as 'top' | 'bottom');
  if (width <= 0 || height <= 0) return null;
  const corners: [MaskCorner, number, number, string][] = [
    ['tl', c.maskLeft, c.maskTop, '左上'], ['tr', c.maskRight, c.maskTop, '右上'],
    ['bl', c.maskLeft, c.maskBottom, '左下'], ['br', c.maskRight, c.maskBottom, '右下'],
  ];
  return <svg ref={svg} className={`absolute inset-0 size-full outline-none ${active ? 'pointer-events-auto' : 'pointer-events-none'}`}
    viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="xMidYMid meet" aria-label="深度区域编辑" tabIndex={active ? 0 : undefined}
    style={{ touchAction: 'none', cursor: mode === 'mask' ? 'crosshair' : undefined }}
    onPointerDown={event => { if (mode === 'mask') begin(event, 'draw'); else stop(event); }} onPointerMove={update}
    onPointerUp={event => finish(event)} onPointerCancel={event => finish(event, true)} onLostPointerCapture={event => finish(event, true)}
    onKeyDown={event => key(event)} onKeyUp={stop} onClick={stop} onDoubleClick={stop} onContextMenu={event => { event.preventDefault(); stop(event); }} onWheel={stop}
    onMouseDown={stop} onMouseUp={stop} onMouseMove={stop} onTouchStart={stop} onTouchMove={stop} onTouchEnd={stop} onTouchCancel={stop} onDragStart={event => { event.preventDefault(); stop(event); }}>
    <polygon points={`${width * .25},${height * c.roiTop} ${width * .75},${height * c.roiTop} ${width},${height * c.roiBottom} 0,${height * c.roiBottom}`}
      fill="cyan" fillOpacity={.06} stroke="cyan" strokeWidth={1} vectorEffect="non-scaling-stroke" pointerEvents="none" />
    {c.maskEnabled !== false && <rect aria-label="角色屏蔽区" x={width * c.maskLeft} y={height * c.maskTop}
      width={width * Math.max(0, c.maskRight - c.maskLeft)} height={height * Math.max(0, c.maskBottom - c.maskTop)}
      fill="orange" fillOpacity={.15} stroke="orange" strokeDasharray="3 3" strokeWidth={1} vectorEffect="non-scaling-stroke"
      pointerEvents={mode === 'mask' ? 'all' : 'none'} style={{ cursor: 'move' }} onPointerDown={event => begin(event, 'move')} />}
    {mode === 'roi' && (['top', 'bottom'] as const).map(action => {
      const y = action === 'top' ? c.roiTop : c.roiBottom;
      return <g key={action} role="slider" aria-label={action === 'top' ? '检测上边界' : '检测下边界'} aria-orientation="vertical"
        aria-valuemin={action === 'top' ? 0 : Math.round((c.roiTop + MIN_REGION_SPAN) * 100)}
        aria-valuemax={action === 'top' ? Math.round((c.roiBottom - MIN_REGION_SPAN) * 100) : 100}
        aria-valuenow={Math.round(y * 100)} aria-valuetext={`${Math.round(y * 100)}%`} tabIndex={0}
        className="outline-none focus-visible:[&>line:last-child]:stroke-white" style={{ cursor: 'ns-resize' }}
        data-action={action} onPointerDown={beginHandle} onKeyDown={keyHandle}>
        <line x1={width * .25} x2={width * .75} y1={height * y} y2={height * y} stroke="transparent" strokeWidth={24} vectorEffect="non-scaling-stroke" />
        <line x1={width * .45} x2={width * .55} y1={height * y} y2={height * y} stroke="cyan" strokeWidth={3} vectorEffect="non-scaling-stroke" pointerEvents="none" />
      </g>;
    })}
    {mode === 'mask' && c.maskEnabled !== false && corners.map(([corner, x, y, label]) => <g key={corner} aria-label={`屏蔽区${label}角`}
      style={{ cursor: corner === 'tl' || corner === 'br' ? 'nwse-resize' : 'nesw-resize' }} data-action={corner} onPointerDown={beginHandle}>
      <circle cx={width * x} cy={height * y} r={0.5} fill="transparent" stroke="transparent" strokeWidth={24} vectorEffect="non-scaling-stroke" />
      <circle cx={width * x} cy={height * y} r={0.5} fill="orange" stroke="orange" strokeWidth={5} vectorEffect="non-scaling-stroke" pointerEvents="none" />
    </g>)}
  </svg>;
}
