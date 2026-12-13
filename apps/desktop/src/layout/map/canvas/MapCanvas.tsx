/**
 * 导航地图画布：底图 `<img>` + 路点/连线 SVG 覆盖层。
 *
 * - 缩放平移只改外层尺寸与偏移，浏览器负责重采样；路点半径按屏幕像素换算，缩放下大小不变。
 * - 光标跟工具走：选择 = 普通箭头（拖动平移/拖动路点），路点 = 十字（单击落点）。
 * - 锁定的路点不可拖动；隐藏的路点不渲染也不参与命中。
 */
import {
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from 'react';
import { type CSSProperties } from 'react';

import { type NavCell, type NavPose, type NavWaypoint } from '@/lib/rpc';
import { cn } from '@/lib/utils';

import {
  INITIAL_VIEW,
  type MapView,
  type Point,
  type DisplayRect,
  type Size,
  containsPoint,
  displayRect,
  hitNearest,
  viewportToMap,
  zoomAround,
} from './map-view-geometry';
import { MAP_TOOL_CURSOR, type MapTool } from './map-tool';

import type { WalkabilityCamera } from '../walkability/walkability-editor-canvas';
import type { ImageViewCommand } from './ImageViewToolbar';
const MARKER_RADIUS_PX = 7;
//: 取色放大镜：直径与放大倍数
const LOUPE_SIZE = 120;
const LOUPE_ZOOM = 6;
const HIT_RADIUS_PX = 10;
const DRAG_THRESHOLD_PX = 3;
const WHEEL_SENSITIVITY = 0.0015;

interface MapCanvasProps {
  readonly image: string;
  readonly overlay?: (camera: WalkabilityCamera, onCameraChange: (camera: WalkabilityCamera) => void) => ReactNode;
  readonly viewCommand?: ImageViewCommand;
  readonly width: number;
  readonly height: number;
  readonly waypoints: readonly NavWaypoint[];
  readonly hiddenIds: ReadonlySet<string>;
  readonly lockedIds: ReadonlySet<string>;
  readonly selectedId: string | null;
  readonly tool: MapTool;
  readonly onAdd: (x: number, y: number) => void;
  readonly onSelect: (id: string | null) => void;
  readonly onMove: (id: string, x: number, y: number) => void;
  readonly onCursorChange: (point: Point | null) => void;
  readonly onZoomChange: (percent: number) => void;
  /** 规划出的 A* 路线（格子坐标），空数组表示不显示。 */
  readonly route?: readonly NavCell[];
  /** 最近一次定位结果，found 为 true 时在地图上标出角色位置。 */
  readonly pose?: NavPose | null;
  /** 取色器取到的点，画一个方框标记。 */
  readonly sample?: Point | null;
  readonly onSample?: (x: number, y: number) => void;
  readonly onTargetPick?: (x: number, y: number) => void;
}

interface DragState {
  readonly pointerId: number;
  readonly startX: number;
  readonly startY: number;
  readonly origin: MapView;
  /** 按住的路点（拖动路点时）；为 null 表示平移画布。 */
  readonly waypointId: string | null;
  moved: boolean;
}

export function MapCanvas({
  image,
  overlay,
  viewCommand,
  width,
  height,
  waypoints,
  hiddenIds,
  lockedIds,
  selectedId,
  tool,
  onAdd,
  onSelect,
  onMove,
  onCursorChange,
  onZoomChange,
  route = [],
  pose = null,
  sample = null,
  onSample,
  onTargetPick,
}: MapCanvasProps): ReactNode {
  const containerRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<DragState | null>(null);
  const [viewport, setViewport] = useState<Size>({ width: 0, height: 0 });
  const [view, setView] = useState<MapView>(INITIAL_VIEW);
  const [draft, setDraft] = useState<Record<string, Point>>({});
  const [hover, setHover] = useState<Point | null>(null);

  const map: Size = { width, height };
  const rect = displayRect(viewport, map, view);
  const mapPerPx = 1 / Math.max(1e-6, rect.scale);

  useEffect(() => {
    const element = containerRef.current;
    if (!element) return;
    const measure = (): void => {
      const width = element.clientWidth;
      const height = element.clientHeight;
      setViewport((current) =>
        current.width === width && current.height === height ? current : { width, height },
      );
    };
    // 挂载时父级可能还没布局完，先量一次再在下一帧补一次；窗口尺寸变化也兜一手
    measure();
    const frame = window.requestAnimationFrame(measure);
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    window.addEventListener('resize', measure);
    return () => {
      window.cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, []);

  useEffect(() => {
    onZoomChange(Math.round(rect.scale * 100));
  }, [onZoomChange, rect.scale]);
  const appliedCommand = useRef<number | null>(null);
  useEffect(() => {
    if (!viewCommand || appliedCommand.current === viewCommand.id) return;
    appliedCommand.current = viewCommand.id;
    // Commands update view only; source pixels and navigation coordinates stay unchanged.
    setView(current => {
      if (viewCommand.type === 'fit') return INITIAL_VIEW;
      if (viewCommand.type === 'actual') { const fit = displayRect(viewport, { width, height }, INITIAL_VIEW).scale; return { zoom: 1 / fit, panX: 0, panY: 0 }; }
      return zoomAround(current, viewport, { width, height }, { x: viewport.width / 2, y: viewport.height / 2 }, viewCommand.type === 'in' ? 1.25 : 0.8);
    });
  }, [viewCommand, viewport, width, height]);

  // 滚轮缩放必须原生监听才能 preventDefault（React 的 onWheel 是 passive）
  useEffect(() => {
    const element = containerRef.current;
    if (!element) return;
    const onWheel = (event: WheelEvent): void => {
      if (overlay) return;
      event.preventDefault();
      const bounds = element.getBoundingClientRect();
      const cursor = { x: event.clientX - bounds.left, y: event.clientY - bounds.top };
      const factor = Math.exp(-event.deltaY * WHEEL_SENSITIVITY);
      const viewSize: Size = { width: element.clientWidth, height: element.clientHeight };
      setView((current) => zoomAround(current, viewSize, { width, height }, cursor, factor));
    };
    element.addEventListener('wheel', onWheel, { passive: false });
    return () => element.removeEventListener('wheel', onWheel);
  }, [width, height, overlay]);

  const localPoint = (event: { clientX: number; clientY: number }): Point => {
    const bounds = containerRef.current?.getBoundingClientRect();
    return { x: event.clientX - (bounds?.left ?? 0), y: event.clientY - (bounds?.top ?? 0) };
  };

  const mapPoint = (event: { clientX: number; clientY: number }): Point =>
    viewportToMap(localPoint(event), rect);

  const visible = waypoints.filter((point) => !hiddenIds.has(point.id));
  const shown: readonly NavWaypoint[] = visible.map((point) =>
    draft[point.id] ? { ...point, ...draft[point.id] } : point,
  );

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0) return;
    const point = mapPoint(event);
    const hit = tool === 'select' && !onTargetPick ? hitNearest(shown, point, HIT_RADIUS_PX * mapPerPx) : null;
    const draggable = hit !== null && !lockedIds.has(hit.id);
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      origin: view,
      waypointId: draggable && hit ? hit.id : null,
      moved: false,
    };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const point = mapPoint(event);
    if (tool === 'color') setHover(containsPoint(point, map) ? point : null);
    onCursorChange(containsPoint(point, map) ? point : null);
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    if (!drag.moved && Math.abs(dx) + Math.abs(dy) <= DRAG_THRESHOLD_PX) return;
    drag.moved = true;
    if (drag.waypointId) {
      const clamped = {
        x: Math.round(Math.min(width, Math.max(0, point.x))),
        y: Math.round(Math.min(height, Math.max(0, point.y))),
      };
      const id = drag.waypointId;
      setDraft((current) => ({ ...current, [id]: clamped }));
      return;
    }
    setView({ ...drag.origin, panX: drag.origin.panX + dx, panY: drag.origin.panY + dy });
  };

  const onPointerUp = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const drag = dragRef.current;
    dragRef.current = null;
    event.currentTarget.releasePointerCapture?.(event.pointerId);
    if (!drag || drag.pointerId !== event.pointerId) return;

    if (drag.waypointId) {
      const id = drag.waypointId;
      const final = draft[id];
      setDraft((current) => {
        const next = { ...current };
        delete next[id];
        return next;
      });
      if (drag.moved && final) onMove(id, final.x, final.y);
      else if (!drag.moved) onSelect(id);
      return;
    }
    if (drag.moved) return;

    const point = mapPoint(event);
    if (onTargetPick && containsPoint(point, map)) { onTargetPick(Math.round(point.x), Math.round(point.y)); return; }
    if (tool === 'waypoint') {
      if (containsPoint(point, map)) onAdd(Math.round(point.x), Math.round(point.y));
      return;
    }
    if (tool === 'color') {
      if (containsPoint(point, map) && onSample) onSample(Math.round(point.x), Math.round(point.y));
      return;
    }
    // 选择工具：点到路点就选中，点空白取消选中
    const hit = hitNearest(shown, point, HIT_RADIUS_PX * mapPerPx);
    onSelect(hit ? hit.id : null);
  };

  const markerRadius = MARKER_RADIUS_PX * mapPerPx;

  return (
    <div
      ref={containerRef}
      data-testid="navigation-map"
      data-tool={tool}
      className={cn('relative min-h-0 flex-1 touch-none select-none overflow-hidden bg-canvas', MAP_TOOL_CURSOR[tool])}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerLeave={() => {
        onCursorChange(null);
        setHover(null);
      }}
      onPointerCancel={() => {
        dragRef.current = null;
      }}
    >
      <div className="absolute" style={{ left: rect.left, top: rect.top, width: rect.width, height: rect.height }}>
        <img
          src={image}
          alt="导航地图"
          draggable={false}
          className="pointer-events-none absolute inset-0 size-full select-none"
        />
        {tool === 'color' && hover ? (
          <div
            data-testid="navigation-loupe"
            aria-hidden="true"
            className="pointer-events-none absolute z-10 overflow-hidden rounded-full border-2 border-brand bg-canvas shadow-xl"
            style={loupeStyle(hover, rect, map, image)}
          />
        ) : null}        <svg
          className="pointer-events-none absolute inset-0 size-full overflow-visible"
          viewBox={`0 0 ${width} ${height}`}
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          {sample ? (
            <rect
              data-testid="nav-sample"
              x={sample.x - markerRadius}
              y={sample.y - markerRadius}
              width={markerRadius * 2}
              height={markerRadius * 2}
              fill="none"
              className="stroke-fg"
              strokeWidth={2 * mapPerPx}
            />
          ) : null}
          {route.length > 1 ? (
            <polyline
              data-testid="nav-route"
              points={route.map(([x, y]) => `${x},${y}`).join(' ')}
              fill="none"
              className="stroke-fg"
              strokeOpacity={0.8}
              strokeWidth={2.5 * mapPerPx}
              strokeLinejoin="round"
            />
          ) : null}
          {pose?.found && pose.x !== undefined && pose.y !== undefined ? (
            <g data-testid="nav-pose">
              <circle
                cx={pose.x}
                cy={pose.y}
                r={markerRadius * 1.6}
                fill="none"
                className="stroke-fg"
                strokeWidth={2 * mapPerPx}
              />
              <circle cx={pose.x} cy={pose.y} r={markerRadius * 0.45} className="fill-fg" />
            </g>
          ) : null}
          {shown.length > 1 ? (
            <polyline
              points={shown.map((point) => `${point.x},${point.y}`).join(' ')}
              fill="none"
              className="stroke-brand"
              strokeWidth={2 * mapPerPx}
              strokeDasharray={`${5 * mapPerPx} ${4 * mapPerPx}`}
            />
          ) : null}
          {visible.map((source, index) => {
            const point = shown[index] ?? source;
            const selected = source.id === selectedId;
            return (
              <g key={source.id} data-testid={`waypoint-marker-${source.id}`}>
                <circle
                  cx={point.x}
                  cy={point.y}
                  r={selected ? markerRadius * 1.3 : markerRadius}
                  className={cn('stroke-panel', selected ? 'fill-fg' : 'fill-brand')}
                  strokeWidth={1.5 * mapPerPx}
                />
                <text
                  x={point.x}
                  y={point.y}
                  textAnchor="middle"
                  dominantBaseline="central"
                  fontSize={9 * mapPerPx}
                  className="fill-panel font-medium"
                >
                  {waypoints.indexOf(source) + 1}
                </text>
              </g>
            );
          })}
        </svg>
      </div>
      {overlay ? <div className="absolute inset-0 z-20" onPointerDown={event => event.stopPropagation()} onPointerMove={event => event.stopPropagation()} onPointerUp={event => event.stopPropagation()} onWheel={event => event.stopPropagation()}>{overlay({ scale: rect.scale, centerX: (viewport.width / 2 - rect.left) / rect.scale, centerY: (viewport.height / 2 - rect.top) / rect.scale }, camera => {
        const fit = displayRect(viewport, map, INITIAL_VIEW).scale;
        setView({ zoom: camera.scale / fit, panX: (width / 2 - camera.centerX) * camera.scale, panY: (height / 2 - camera.centerY) * camera.scale });
      })}</div> : null}
    </div>
  );
}

/** 取色放大镜的位置与背景：以指针处的地图像素为中心，放大 LOUPE_ZOOM 倍。 */
function loupeStyle(point: Point, rect: DisplayRect, map: Size, image: string): CSSProperties {
  const offset = rect.scale * LOUPE_ZOOM;
  return {
    width: LOUPE_SIZE,
    height: LOUPE_SIZE,
    // 放大镜挂在「地图图层」里，所以用图层内坐标（地图像素 × scale）
    left: point.x * rect.scale + 16,
    top: point.y * rect.scale - LOUPE_SIZE - 8,
    backgroundImage: `url(${image})`,
    backgroundRepeat: 'no-repeat',
    backgroundSize: `${map.width * offset}px ${map.height * offset}px`,
    backgroundPosition: `${LOUPE_SIZE / 2 - point.x * offset}px ${LOUPE_SIZE / 2 - point.y * offset}px`,
  };
}