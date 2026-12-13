import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  type ReactNode,
} from 'react';

import type { YoloPreviewDet } from '@/lib/rpc';
import { cn } from '@/lib/utils';
import { AnnotationFloatingEditor } from '../annotate/AnnotationFloatingEditor';
import { useLiveFrame } from './dialog/use-live-frame';

type MarkRect = readonly [number, number, number, number];
type Corner = 'nw' | 'ne' | 'sw' | 'se';
const MIN_MARK_SIZE = 0.005;
const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));
/** 中间画面缩放范围（滚轮）：标注细节时放大，1 = 自适应原始大小。 */
const MIN_ZOOM = 1;
const MAX_ZOOM = 8;
const ZOOM_STEP = 1.15;

/** 平移限制：放大后画面必须始终盖住原来的显示区域，不能拖出黑边。 */
function clampView(zoom: number, x: number, y: number, width: number, height: number) {
  const minX = width * (1 - zoom);
  const minY = height * (1 - zoom);
  return { zoom, x: clamp(x, minX, 0), y: clamp(y, minY, 0) };
}

interface MarkGesture {
  id: string;
  rect: MarkRect;
  startX: number;
  startY: number;
  pointerId: number;
  corner?: Corner;
}

export interface VideoMark {
  readonly id: string;
  readonly rect: readonly [number, number, number, number];
  readonly label: string;
  readonly color: string;
  readonly enabled: boolean;
  readonly pending?: boolean;
  readonly sample?: boolean;
}

export interface VideoPreview {
  readonly dets: readonly YoloPreviewDet[];
  readonly ms: number;
}

export function YoloVideoStage({
  frameAreaRef,
  boxRef,
  fitBox,
  displayUrl,
  deviceId = '',
  live = false,
  marks,
  roi,
  preview,
  previewDevice,
  running,
  inputMode,
  tool = 'draw',
  isEditMode,
  dragging,
  resW,
  resH,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onRetry,
  selectedMarkId,
  editingDisabled = false,
  onSelectMark,
  onUpdateMark,
  onDeleteMark,
  onMarkLabelChange,
  classes = [],
  showFloatingEditor = true,
  colorForClass,
}: {
  frameAreaRef: RefObject<HTMLDivElement | null>;
  boxRef: RefObject<HTMLDivElement | null>;
  fitBox: { left: number; top: number; width: number; height: number } | null;
  displayUrl?: string | null;
  /** 实时画面订阅用：只有 live=true 时舞台自己订阅设备帧。 */
  deviceId?: string;
  live?: boolean;
  marks: readonly VideoMark[];
  classes?: readonly string[];
  showFloatingEditor?: boolean;
  roi: readonly [number, number, number, number] | null;
  preview: VideoPreview | null;
  previewDevice: string | null;
  running: boolean;
  inputMode: 'mark' | 'roi' | 'control';
  /** 当前标注工具：选择/矩形；null = 还没选工具，画面只看不改 */
  tool?: 'select' | 'draw' | null;
  isEditMode: boolean;
  dragging: readonly [number, number, number, number] | null;
  resW: number;
  resH: number;
  onPointerDown: (event: ReactPointerEvent<HTMLDivElement>) => void;
  onPointerMove: (event: ReactPointerEvent<HTMLDivElement>) => void;
  onPointerUp: (event: ReactPointerEvent<HTMLDivElement>) => void;
  onRetry: () => void;
  selectedMarkId?: string | null;
  editingDisabled?: boolean;
  onSelectMark?: (id: string | null) => void;
  onUpdateMark?: (id: string, rect: MarkRect) => void;
  onDeleteMark?: (id: string) => void;
  onMarkLabelChange?: (id: string, label: string) => void;
  colorForClass?: (label: string) => string;
}): ReactNode {
  const gestureRef = useRef<MarkGesture | null>(null);
  // 实时帧只在 live 模式下由本组件订阅：冻结画面（标注/审核）不再被 30fps 帧刷新拖着重渲染。
  const liveFrame = useLiveFrame(deviceId, live);
  const imageUrl = live ? (liveFrame?.imageUrl ?? displayUrl) : displayUrl;
  const frameW = live ? (liveFrame?.resolution[0] ?? resW) : resW;
  const frameH = live ? (liveFrame?.resolution[1] ?? resH) : resH;
  const [crosshair, setCrosshair] = useState<{ x: number; y: number } | null>(null);
  // 滚轮缩放 + 拖动平移：只改画面这一层的 transform，框/十字仍是百分比定位，
  // 坐标换算全部走 getBoundingClientRect，所以放大后画的框依然准。
  const [view, setView] = useState({ zoom: MIN_ZOOM, x: 0, y: 0 });
  const panRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    originX: number;
    originY: number;
  } | null>(null);
  const frameLeft = fitBox?.left ?? 0;
  const frameTop = fitBox?.top ?? 0;
  const frameWidth = fitBox?.width ?? 0;
  const frameHeight = fitBox?.height ?? 0;
  useEffect(() => {
    const area = frameAreaRef.current;
    if (!area || frameWidth <= 0 || frameHeight <= 0) return;
    const onWheel = (event: WheelEvent): void => {
      // 滚轮要缩放画面而不是滚动外层容器
      event.preventDefault();
      const areaBox = area.getBoundingClientRect();
      const localX = event.clientX - areaBox.left - frameLeft;
      const localY = event.clientY - areaBox.top - frameTop;
      setView((prev) => {
        const zoom = clamp(
          prev.zoom * (event.deltaY < 0 ? ZOOM_STEP : 1 / ZOOM_STEP),
          MIN_ZOOM,
          MAX_ZOOM,
        );
        if (zoom === prev.zoom) return prev;
        // 以光标为锚点缩放：光标下的那块画面保持不动
        const anchorX = (localX - prev.x) / prev.zoom;
        const anchorY = (localY - prev.y) / prev.zoom;
        return clampView(
          zoom,
          localX - anchorX * zoom,
          localY - anchorY * zoom,
          frameWidth,
          frameHeight,
        );
      });
    };
    area.addEventListener('wheel', onWheel, { passive: false });
    return () => area.removeEventListener('wheel', onWheel);
  }, [frameAreaRef, frameLeft, frameTop, frameWidth, frameHeight]);
  const showCrosshair =
    !running && !editingDisabled && (inputMode === 'roi' || (inputMode === 'mark' && tool === 'draw'));
  const trackPointer = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (!showCrosshair) return;
    const box = boxRef.current?.getBoundingClientRect();
    if (!box?.width || !box.height) return;
    const x = (event.clientX - box.left) / box.width;
    const y = (event.clientY - box.top) / box.height;
    setCrosshair(x >= 0 && x <= 1 && y >= 0 && y <= 1 ? { x, y } : null);
  };
  // 没选工具时画面只看不改：不抢指针，也不给框加可点/可拖的样式。
  const canEdit = !running && !editingDisabled && inputMode === 'mark' && tool !== null;
  const selectedMark = canEdit ? marks.find((mark) => mark.id === selectedMarkId && mark.enabled) : undefined;
  useEffect(() => {
    if (
      gestureRef.current &&
      (!canEdit ||
        gestureRef.current.id !== selectedMarkId ||
        !marks.some((mark) => mark.id === selectedMarkId && mark.enabled))
    ) {
      gestureRef.current = null;
    }
  }, [selectedMarkId, canEdit, marks, displayUrl]);

  const startGesture = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>, mark: VideoMark, corner?: Corner): void => {
      event.stopPropagation();
      if (event.button !== 0 || gestureRef.current) return;
      event.preventDefault();
      event.currentTarget.focus();
      onSelectMark?.(mark.id);
      const box = boxRef.current?.getBoundingClientRect();
      if (!onUpdateMark || !box?.width || !box.height) return;
      gestureRef.current = {
        id: mark.id,
        rect: mark.rect,
        pointerId: event.pointerId,
        corner,
        startX: (event.clientX - box.left) / box.width,
        startY: (event.clientY - box.top) / box.height,
      };
      event.currentTarget.setPointerCapture(event.pointerId);
    },
    [boxRef, onSelectMark, onUpdateMark],
  );

  const moveGesture = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>): void => {
      event.stopPropagation();
      const gesture = gestureRef.current;
      const box = boxRef.current?.getBoundingClientRect();
      if (!canEdit || !gesture || gesture.pointerId !== event.pointerId || !box?.width || !box.height) return;
      const dx = (event.clientX - box.left) / box.width - gesture.startX;
      const dy = (event.clientY - box.top) / box.height - gesture.startY;
      const [x, y, width, height] = gesture.rect;
      let rect: MarkRect;
      if (!gesture.corner) {
        rect = [clamp(x + dx, 0, 1 - width), clamp(y + dy, 0, 1 - height), width, height];
      } else {
        const west = gesture.corner.endsWith('w');
        const north = gesture.corner.startsWith('n');
        const left = west ? clamp(x + dx, 0, x + width - MIN_MARK_SIZE) : x;
        const top = north ? clamp(y + dy, 0, y + height - MIN_MARK_SIZE) : y;
        const right = west ? x + width : clamp(x + width + dx, x + MIN_MARK_SIZE, 1);
        const bottom = north ? y + height : clamp(y + height + dy, y + MIN_MARK_SIZE, 1);
        rect = [left, top, right - left, bottom - top];
      }
      onUpdateMark?.(gesture.id, rect);
    },
    [boxRef, canEdit, onUpdateMark],
  );

  const finishGesture = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>, cancel = false): void => {
      event.stopPropagation();
      const gesture = gestureRef.current;
      if (!gesture || gesture.pointerId !== event.pointerId) return;
      gestureRef.current = null;
      if (cancel) onUpdateMark?.(gesture.id, gesture.rect);
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
    },
    [onUpdateMark],
  );

  return (
    <div
      ref={frameAreaRef}
      data-testid="yolo-example-frame"
      onKeyDown={(event) => {
        if (!selectedMark) return;
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          const gesture = gestureRef.current;
          if (gesture) onUpdateMark?.(gesture.id, gesture.rect);
          gestureRef.current = null;
          onSelectMark?.(null);
        } else if (event.key === 'Delete' || event.key === 'Backspace') {
          event.preventDefault();
          event.stopPropagation();
          onDeleteMark?.(selectedMark.id);
        }
      }}
      onPointerDownCapture={(event) => {
        // 中键拖动平移；不能画框时（实时/无工具）左键也能拖动看细节。
        // 捕获阶段拦下，避免画框层/触控层把这次按下当成画框或点按设备。
        const wantsPan =
          event.button === 1 || (event.button === 0 && !canEdit && inputMode !== 'control');
        if (!wantsPan || view.zoom <= MIN_ZOOM) return;
        event.preventDefault();
        event.stopPropagation();
        panRef.current = {
          pointerId: event.pointerId,
          startX: event.clientX,
          startY: event.clientY,
          originX: view.x,
          originY: view.y,
        };
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={(event) => {
        const pan = panRef.current;
        if (!pan || pan.pointerId !== event.pointerId) return;
        setView((prev) =>
          clampView(
            prev.zoom,
            pan.originX + (event.clientX - pan.startX),
            pan.originY + (event.clientY - pan.startY),
            frameWidth,
            frameHeight,
          ),
        );
      }}
      onPointerUp={(event) => {
        if (panRef.current?.pointerId !== event.pointerId) return;
        panRef.current = null;
        if (event.currentTarget.hasPointerCapture(event.pointerId)) {
          event.currentTarget.releasePointerCapture(event.pointerId);
        }
      }}
      className={cn(
        'relative min-h-[140px] w-full flex-1 select-none overflow-hidden bg-canvas transition-colors',
        inputMode === 'control' && 'ring-1 ring-inset ring-line',
      )}
    >
      {imageUrl && fitBox ? (
        <div
          ref={boxRef}
          onPointerMoveCapture={trackPointer}
          onPointerLeave={() => setCrosshair(null)}
          className="absolute"
          style={{
            left: fitBox.left,
            top: fitBox.top,
            width: fitBox.width,
            height: fitBox.height,
            transform: `translate(${view.x}px, ${view.y}px) scale(${view.zoom})`,
            transformOrigin: '0 0',
          }}
        >
          <img
            src={imageUrl}
            alt={running ? '实时画面' : '冻结画面'}
            draggable={false}
            className="h-full w-full object-contain"
          />
          {preview?.dets.map((det, index) => (
            <div
              key={`d${index}`}
              className="pointer-events-none absolute border border-confirmed/80"
              style={{
                left: `${(det.bbox[0] / frameW) * 100}%`,
                top: `${(det.bbox[1] / frameH) * 100}%`,
                width: `${((det.bbox[2] - det.bbox[0]) / frameW) * 100}%`,
                height: `${((det.bbox[3] - det.bbox[1]) / frameH) * 100}%`,
              }}
            >
              <span
                data-testid={`yolo-detection-label-${index}`}
                className={cn(
                  // 不按框宽截断：框很小时也要看得清类别名（用 w-max 让它按文字撑开）
                  'absolute left-0 z-10 w-max whitespace-nowrap rounded-sm bg-panel/95 px-1 text-[10px] leading-4 text-confirmed shadow',
                  (det.bbox[1] / frameH) * fitBox.height >= 18 ? 'bottom-full mb-px' : 'top-full mt-px',
                )}
              >
                {det.class} <span className="tabular-nums opacity-75">{Math.round(det.conf * 100)}%</span>
              </span>
            </div>
          ))}
          {roi ? (
            <div
              className="pointer-events-none absolute border border-dashed border-brand/70"
              style={{
                left: `${roi[0] * 100}%`,
                top: `${roi[1] * 100}%`,
                width: `${roi[2] * 100}%`,
                height: `${roi[3] * 100}%`,
              }}
            />
          ) : null}
          {dragging ? (
            <div
              className="pointer-events-none absolute border border-dashed border-brand bg-brand/10"
              style={{
                left: `${dragging[0] * 100}%`,
                top: `${dragging[1] * 100}%`,
                width: `${dragging[2] * 100}%`,
                height: `${dragging[3] * 100}%`,
              }}
            />
          ) : null}
          {showCrosshair && crosshair ? (
            <div
              aria-hidden="true"
              data-testid="yolo-crosshair"
              className="pointer-events-none absolute inset-0 z-20 overflow-hidden"
            >
              <div
                data-testid="yolo-crosshair-horizontal"
                className="absolute left-0 w-full border-t border-dashed border-white/80"
                style={{ top: `${crosshair.y * 100}%` }}
              />
              <div
                data-testid="yolo-crosshair-vertical"
                className="absolute top-0 h-full border-l border-dashed border-white/80"
                style={{ left: `${crosshair.x * 100}%` }}
              />
            </div>
          ) : null}
          <div
            data-testid="yolo-draw-layer"
            className={cn(
              'absolute inset-0 touch-none',
              inputMode === 'control'
                ? 'cursor-pointer'
                : running || (inputMode === 'mark' && tool === null)
                  ? 'pointer-events-none'
                  : inputMode === 'mark' && tool === 'select'
                    ? 'cursor-default'
                    : 'cursor-crosshair',
            )}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
          />
          {/* Gesture refs are accessed only in deferred pointer handlers, not in the render loop. */}
          {/* eslint-disable-next-line react-hooks/refs */}
          {marks.map((mark) => {
            const interactive = canEdit && mark.enabled;
            const selected = interactive && mark.id === selectedMarkId;
            const rect = mark.rect;
            return (
              <div
                key={mark.id}
                data-testid={`yolo-mark-${mark.id}`}
                data-kind={mark.pending ? 'candidate' : mark.sample === true ? 'sample' : 'annotation'}
                role={interactive ? 'button' : undefined}
                aria-label={interactive ? `选择标注 ${mark.label}` : undefined}
                aria-pressed={interactive ? selected : undefined}
                tabIndex={interactive ? 0 : undefined}
                className={cn(
                  'absolute border',
                  mark.pending || mark.sample === true ? 'border-dashed' : 'border-solid',
                  interactive
                    ? 'z-10 cursor-pointer touch-none focus-visible:outline-none'
                    : 'pointer-events-none',
                  selected && 'z-20 border-2',
                  interactive && !selected && 'focus-visible:border-2',
                )}
                style={{
                  left: `${rect[0] * 100}%`,
                  top: `${rect[1] * 100}%`,
                  width: `${rect[2] * 100}%`,
                  height: `${rect[3] * 100}%`,
                  color: colorForClass?.(mark.label) ?? mark.color,
                  borderColor: colorForClass?.(mark.label) ?? mark.color,
                  opacity: running ? 0.25 : mark.enabled ? 1 : 0.35,
                }}
                onPointerDown={interactive ? (event) => startGesture(event, mark) : undefined}
                onPointerMove={interactive ? moveGesture : undefined}
                onPointerUp={interactive ? (event) => finishGesture(event) : undefined}
                onPointerCancel={interactive ? (event) => finishGesture(event, true) : undefined}
                onLostPointerCapture={interactive ? (event) => finishGesture(event, true) : undefined}
                onClick={
                  interactive
                    ? (event) => {
                        event.stopPropagation();
                        onSelectMark?.(mark.id);
                      }
                    : undefined
                }
                onKeyDown={
                  interactive
                    ? (event) => {
                        if (event.key === 'Enter' || event.key === ' ') {
                          event.preventDefault();
                          event.stopPropagation();
                          onSelectMark?.(mark.id);
                        }
                      }
                    : undefined
                }
              >
                <span
                  data-testid={`yolo-mark-label-${mark.id}`}
                  className={cn(
                    'pointer-events-none absolute left-0 max-w-full truncate whitespace-nowrap bg-panel/90 px-1 text-[10px] leading-4',
                    rect[1] * (fitBox?.height ?? frameH) >= 18 ? 'bottom-full mb-px' : 'top-full mt-px',
                  )}
                  style={{ color: mark.color }}
                >
                  {mark.pending ? '候选 · ' : ''}
                  {mark.label}
                </span>
                {selected && onUpdateMark
                  ? (['nw', 'ne', 'sw', 'se'] as const).map((corner) => (
                      <div
                        key={corner}
                        data-corner={corner}
                        tabIndex={-1}
                        onPointerMove={moveGesture}
                        onPointerUp={(event) => finishGesture(event)}
                        onPointerCancel={(event) => finishGesture(event, true)}
                        onLostPointerCapture={(event) => finishGesture(event, true)}
                        className={cn(
                          'absolute size-3 border border-current bg-panel',
                          corner.startsWith('n') ? '-top-1.5' : '-bottom-1.5',
                          corner.endsWith('w') ? '-left-1.5' : '-right-1.5',
                          corner === 'nw' || corner === 'se' ? 'cursor-nwse-resize' : 'cursor-nesw-resize',
                        )}
                        onPointerDown={(event) => startGesture(event, mark, corner)}
                      />
                    ))
                  : null}
              </div>
            );
          })}
        </div>
      ) : (
        <div className="flex h-full flex-col items-center justify-center gap-2 text-badge text-faint">
          还没有画面：先连接设备，等画面出来
          <button
            type="button"
            onClick={onRetry}
            className="h-7 rounded-sm border border-line px-3 text-dim hover:bg-raised hover:text-fg"
          >
            重试取画面
          </button>
        </div>
      )}
      {showFloatingEditor && selectedMark && imageUrl && fitBox ? (
        <AnnotationFloatingEditor
          selected={selectedMark}
          marks={marks}
          classes={classes}
          onSelect={onSelectMark}
          onRename={onMarkLabelChange}
          onDelete={onDeleteMark}
        />
      ) : null}
      <div className="pointer-events-none absolute right-2 top-2 flex items-center gap-2 bg-panel/90 px-1.5 py-1 text-[10px] leading-none text-dim">
        <span
          className={cn(
            'inline-flex items-center gap-1',
            running ? 'text-confirmed' : inputMode === 'control' ? 'text-brand' : 'text-dim',
          )}
        >
          <span
            className={cn(
              'size-1.5 rounded-full',
              running ? 'animate-pulse bg-confirmed' : inputMode === 'control' ? 'bg-brand' : 'bg-idle',
            )}
          />
          {running ? '实时检测' : inputMode === 'control' ? '控制中' : isEditMode ? '参考帧' : '标注'}
        </span>
        {preview ? (
          <span
            className="tabular-nums"
            title={`${running ? '' : '上次检测 · '}${preview.ms.toFixed(0)}ms${previewDevice ? ` · ${previewDevice}` : ''}`}
          >
            {preview.dets.length} 个目标
          </span>
        ) : running ? (
          <span>等待结果…</span>
        ) : null}
      </div>
    </div>
  );
}
