import { WalkabilityCanvasControls } from './walkability-canvas-controls';
import { useEffect, useRef, useState, type PointerEvent } from 'react';
import type { WalkabilityOperation, WalkabilityPoint, WalkabilityState } from '@/lib/rpc/nav-walkability';
import { useMapGridStore } from '../canvas/map-grid.store';
import { gridRectangle, zoomAt } from './grid-edit-geometry';
import { MapGridOverlay } from '../canvas/MapGridOverlay';
import { nativePoint, rectangleOperation, WALKABILITY_COLORS } from './walkability-editor-logic';

export type WalkabilityTool = 'pan' | 'brush' | 'rect';
export type WalkabilityView = 'original' | 'mask' | 'overlay';
export interface WalkabilityCamera {
  readonly scale: number;
  readonly centerX: number;
  readonly centerY: number;
}
export interface WalkabilityEditorCanvasProps {
  readonly width: number; readonly height: number; readonly originalImage: string | null; readonly mask: string | null;
  readonly view: WalkabilityView; readonly tool: WalkabilityTool; readonly state: WalkabilityState;
  readonly brushSize: number; readonly disabled: boolean; readonly onOperation: (operation: WalkabilityOperation) => void;
  /** Parent-authoritative edits not yet represented by the raster mask. */
  readonly optimisticOperations?: readonly WalkabilityOperation[];
  readonly selectingRegion?: boolean;
  readonly selectedRegion?: {x:number;y:number;width:number;height:number};
  readonly onRegion?: (region:{x:number;y:number;width:number;height:number})=>void;
  readonly onPick?: (point: WalkabilityPoint) => void;
  readonly route?: number[][];
  readonly endpoints?: {sx:number;sy:number;ex:number;ey:number};
  readonly onDrawing?: (drawing: boolean) => void;
  /** Absolute native-map camera, independent of pane dimensions. */
  readonly camera?: WalkabilityCamera;
  readonly onCameraChange?: (camera: WalkabilityCamera) => void;
  readonly fixedFit?: number;
  readonly hideLegend?: boolean;
  readonly hideControls?: boolean;
  readonly onViewportSize?: (size: { width: number; height: number }) => void;
}
function OperationShape({ operation }: { readonly operation: WalkabilityOperation }) {
  if (operation.kind === 'filter') return null;
  const color = WALKABILITY_COLORS[operation.state];
  if (operation.kind === 'rect') return <rect x={operation.x} y={operation.y} width={operation.width} height={operation.height} fill={color} />;
  if (operation.kind === 'polygon') return <polygon points={operation.points.map(point => `${point.x},${point.y}`).join(' ')} fill={color} />;
  return <g fill={color} stroke={color} strokeWidth={operation.radius * 2} strokeLinecap="round" strokeLinejoin="round"><polyline fill="none" points={operation.points.map(point => `${point.x},${point.y}`).join(' ')} /><circle cx={operation.points[0]?.x} cy={operation.points[0]?.y} r={operation.radius} stroke="none" /></g>;
}
export function WalkabilityEditorCanvas({ width, height, originalImage, mask, view, tool, state, brushSize, disabled, onOperation, optimisticOperations = [], onDrawing, route, endpoints, onPick, selectingRegion, selectedRegion, onRegion, camera, onCameraChange, fixedFit, hideLegend = false, hideControls = false, onViewportSize }: WalkabilityEditorCanvasProps) {
  const grid = useMapGridStore();
  const viewport = useRef<HTMLDivElement>(null);
  const image = useRef<SVGSVGElement>(null);
  const [size, setSize] = useState({ width: 800, height: 500 });
  const [localZoom, setLocalZoom] = useState(1);
  const [localPan, setLocalPan] = useState({ x: 0, y: 0 });
  const [active, setActive] = useState<WalkabilityOperation | null>(null);
  const gesture = useRef<{ id: number; start: WalkabilityPoint; client: WalkabilityPoint; pan: WalkabilityPoint; operation: WalkabilityOperation | null } | null>(null);
  useEffect(() => {
    if (!viewport.current || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => { if (entry) setSize({ width: entry.contentRect.width, height: entry.contentRect.height }); });
    observer.observe(viewport.current); return () => observer.disconnect();
  }, []);
  useEffect(() => { onViewportSize?.(size); }, [size, onViewportSize]);
  const fit = fixedFit ?? Math.max(0.001, Math.min((size.width - 24) / width, (size.height - 24) / height));
  const zoom = camera ? camera.scale / fit : localZoom;
  const pan = camera ? { x: (width / 2 - camera.centerX) * camera.scale, y: (height / 2 - camera.centerY) * camera.scale } : localPan;
  const updateCamera = (nextZoom: number, nextPan = pan) => {
    if (!camera) { setLocalZoom(nextZoom); setLocalPan(nextPan); }
    onCameraChange?.({ scale: fit * nextZoom, centerX: width / 2 - nextPan.x / (fit * nextZoom), centerY: height / 2 - nextPan.y / (fit * nextZoom) });
  };
  const rectangle = (start: WalkabilityPoint, end: WalkabilityPoint) => grid.enabled && grid.snap ? gridRectangle(start, end, state, grid.cellSize, width, height) : rectangleOperation(start, end, state);
  const point = (event: PointerEvent) => nativePoint(event.clientX, event.clientY, image.current!.getBoundingClientRect(), width, height);
  const start = (event: PointerEvent<HTMLDivElement>) => {
    if (gesture.current || !image.current || (event.button !== 0 && event.button !== 1)) return;
    if (onPick && event.button === 0) {
      const bounds = image.current.getBoundingClientRect();
      if(event.clientX>=bounds.left && event.clientX<bounds.right && event.clientY>=bounds.top && event.clientY<bounds.bottom){event.preventDefault();onPick(point(event));}
      return;
    }
    const panning = event.button === 1 || (!selectingRegion && (disabled || view === 'original' || tool === 'pan'));
    const bounds = image.current.getBoundingClientRect();
    if (!panning && (event.clientX < bounds.left || event.clientX >= bounds.right || event.clientY < bounds.top || event.clientY >= bounds.bottom)) return;
    event.preventDefault(); event.currentTarget.setPointerCapture(event.pointerId);
    const position = point(event);
    const operation: WalkabilityOperation | null = panning ? null : selectingRegion ? rectangleOperation(position,position,0) : tool === 'rect' ? rectangle(position, position) : { kind: 'stroke', points: [position], radius: Math.max(1, Math.ceil(brushSize / 2)), state, source: 'manual' };
    gesture.current = { id: event.pointerId, start: position, client: { x: event.clientX, y: event.clientY }, pan, operation };
    setActive(operation); onDrawing?.(operation !== null);
  };
  const move = (event: PointerEvent<HTMLDivElement>) => {
    const current = gesture.current;
    if (!current || current.id !== event.pointerId) return;
    if (!current.operation) { updateCamera(zoom, { x: current.pan.x + event.clientX - current.client.x, y: current.pan.y + event.clientY - current.client.y }); return; }
    const position = point(event);
    if (current.operation.kind === 'rect') current.operation = selectingRegion ? rectangleOperation(current.start,position,0) : rectangle(current.start, position);
    else if (current.operation.kind === 'stroke' && current.operation.points.length < 512) {
      const last = current.operation.points[current.operation.points.length - 1]!;
      if (last.x !== position.x || last.y !== position.y) current.operation = { ...current.operation, points: [...current.operation.points, position] };
    }
    setActive(current.operation);
  };
  const finish = (event: PointerEvent<HTMLDivElement>, cancel: boolean) => {
    const current = gesture.current;
    if (!current || current.id !== event.pointerId) return;
    if (!cancel) move(event);
    gesture.current = null; setActive(null); onDrawing?.(false);
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    if (!cancel && current.operation) {
      if(selectingRegion && current.operation.kind==='rect')onRegion?.({x:current.operation.x,y:current.operation.y,width:current.operation.width,height:current.operation.height});
      else onOperation(current.operation);
    }
  };
  useEffect(() => {
    const element = viewport.current;
    if (!element) return;
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      if (gesture.current) return;
      const bounds = element.getBoundingClientRect();
      const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? bounds.height : 1);
      const next = Math.max(0.1, Math.min(64, zoom * Math.exp(-delta * 0.0015)));
      updateCamera(next, zoomAt(zoom, next, pan, { x: event.clientX-bounds.left-bounds.width/2, y: event.clientY-bounds.top-bounds.height/2 }));
    };
    element.addEventListener('wheel', wheel, { passive: false });
    return () => element.removeEventListener('wheel', wheel);
  });
  return <div className="flex min-h-0 min-w-0 flex-1 flex-col">
    <div ref={viewport} data-testid="walkability-viewport" className="relative min-h-0 flex-1 overflow-hidden bg-canvas" style={{ touchAction: 'none', cursor: onPick || selectingRegion ? 'crosshair' : disabled || view === 'original' || tool === 'pan' ? 'grab' : 'crosshair' }} onPointerDown={start} onPointerMove={move} onPointerUp={event => finish(event, false)} onPointerCancel={event => finish(event, true)} onLostPointerCapture={event => finish(event, true)}>
      <svg ref={image} aria-label="通行蒙版画布" role="img" viewBox={`0 0 ${width} ${height}`} className="absolute select-none" style={{ width: width * fit, height: height * fit, left: '50%', top: '50%', transform: `translate(-50%, -50%) translate(${pan.x}px, ${pan.y}px) scale(${zoom})`, background: '#263342' }}>
        {view !== 'mask' && originalImage ? <image href={originalImage} width={width} height={height} preserveAspectRatio="none" /> : null}
        {view !== 'original' && mask ? <image href={mask} width={width} height={height} opacity={view === 'overlay' ? 0.6 : 1} preserveAspectRatio="none" /> : null}
        {view !== 'original' && optimisticOperations.length > 0 ? <g data-testid="walkability-optimistic-operations" opacity={view === 'overlay' ? 0.6 : 1} pointerEvents="none">{optimisticOperations.map((operation, index) => <OperationShape key={index} operation={operation} />)}</g> : null}
        {route && route.length > 1 ? <polyline data-testid="walkability-test-route" points={route.map(point=>point.join(',')).join(' ')} fill="none" stroke="#facc15" strokeWidth={3/(fit*zoom)} strokeLinejoin="round" /> : null}
        {endpoints?([{x:endpoints.sx,y:endpoints.sy,label:'起',color:'#17defe'},{x:endpoints.ex,y:endpoints.ey,label:'终',color:'#fbbf24'}]).map(point=><g key={point.label} data-testid={point.label==='起'?'route-start-marker':'route-end-marker'} aria-label={`${point.label}点 ${point.x}, ${point.y}`} transform={`translate(${point.x} ${point.y}) scale(${1/(fit*zoom)})`} pointerEvents="none"><circle r={7} fill="#171b22" stroke={point.color} strokeWidth={2}/><path d="M -11 0 H -5 M 5 0 H 11 M 0 -11 V -5 M 0 5 V 11" stroke={point.color} strokeWidth={1.5}/><rect x={10} y={-23} width={24} height={20} rx={2} fill="#171b22"/><text x={22} y={-9} textAnchor="middle" fill={point.color} fontSize={12}>{point.label}</text></g>):null}
        {selectedRegion ? <rect data-testid="ai-selected-region" {...selectedRegion} fill="none" stroke="white" strokeWidth={2/(fit*zoom)} strokeDasharray={`${6/(fit*zoom)} ${4/(fit*zoom)}`} />:null}
        {active ? <g opacity={0.75}><OperationShape operation={active} /></g> : null}
      </svg>
      <MapGridOverlay left={(size.width-width*fit*zoom)/2+pan.x} top={(size.height-height*fit*zoom)/2+pan.y} width={width} height={height} scale={fit*zoom} viewportWidth={size.width} viewportHeight={size.height} />
    </div>
    {!hideControls && <WalkabilityCanvasControls width={width} height={height} scale={zoom * fit} disabled={!!active} hideLegend={hideLegend}
      onZoomOut={() => updateCamera(Math.max(0.1, zoom / 1.25))} onZoomIn={() => updateCamera(Math.min(64, zoom * 1.25))} onFit={() => updateCamera(1, { x: 0, y: 0 })} />}
  </div>;
}
