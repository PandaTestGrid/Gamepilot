import { Check } from 'lucide-react';
import {
  memo,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import { cn } from '@/lib/utils';

import {
  EMPTY_FRAME_MEDIA,
  frameMediaKey,
  useFrameMediaVersion,
  type FrameMediaSource,
} from '../yolo/dialog/frame-media-store';

export interface TimelineAnnotation {
  readonly id: string;
  readonly frameIndex: number;
  readonly image: string;
  readonly label: string;
  readonly rect?: readonly [number, number, number, number];
}

export interface FrameTimelineProps {
  readonly indices: readonly number[];
  readonly cursor: number;
  readonly disabled?: boolean;
  readonly recording?: boolean;
  readonly fps?: number;
  /** 帧/缩略图缓存：缩略图由 store 提供，时间轴自己订阅，不经过编辑器顶层 state。 */
  readonly media?: FrameMediaSource;
  readonly annotations?: readonly TimelineAnnotation[];
  readonly showAnnotationTrack?: boolean;
  readonly onSelectAnnotation?: (id: string) => void;
  /** 选中的帧位置（多选区间）；与播放头解耦 */
  readonly selection?: readonly number[];
  readonly onSelectionChange?: (positions: readonly number[]) => void;
  readonly onDeleteSelection?: () => void;
  readonly recordingId?: string;
  readonly onSeek: (position: number) => void;
  /** 回放中：白线不动，胶片在它下面滚动，当前帧始终对着白线。 */
  readonly playing?: boolean;
  readonly playbackFps?: number;
  /** 时间轴获得焦点时按空格 = 播放 / 暂停。 */
  readonly onTogglePlay?: () => void;
  readonly sliderTestId?: string;
}

const BASE_FRAME_STEP = 78;
const MIN_FRAME_STEP = 24;
const MAX_FRAME_STEP = 156;
const FRAME_GAP = 2;
const TRACK_PADDING = 4;
const OVERSCAN = 2;
const SCROLL_SEEK_INTERVAL = 80;
const EMPTY_INDICES: readonly number[] = [];

/** 保存帧数 / 采样后的有效 fps；真实帧号可能因抽帧而不连续。 */
export function takeDurationText(indices: readonly number[], recordedFps?: number): string | null {
  if (indices.length < 2 || !recordedFps || recordedFps <= 0) return null;
  return `${((indices.length - 1) / recordedFps).toFixed(1)}s`;
}

/** 全帧连续轨道，只挂载视口附近的格子；刻度、胶片和滚动条各占独立区域。 */
export const FrameTimeline = memo(function FrameTimeline({
  indices = EMPTY_INDICES,
  cursor,
  disabled = false,
  recording = false,
  fps,
  media = EMPTY_FRAME_MEDIA,
  annotations,
  showAnnotationTrack = true,
  onSelectAnnotation,
  selection,
  onSelectionChange,
  onDeleteSelection,
  recordingId,
  onSeek,
  playing = false,
  playbackFps = 8,
  onTogglePlay,
  sliderTestId = 'yolo-frame-slider',
}: FrameTimelineProps): ReactNode {
  const trackRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const draggingRef = useRef(false);
  const lastSeekRef = useRef<number | null>(null);
  const downRef = useRef<{ position: number; moved: boolean } | null>(null);
  const [viewport, setViewport] = useState({ left: 0, width: 800 });
  const [step, setStep] = useState(BASE_FRAME_STEP);
  const stepRef = useRef(step);
  const zoomLeftRef = useRef<number | null>(null);
  const rangeDragRef = useRef<{ edge: 'start' | 'end'; anchor: number } | null>(null);
  const frameWidth = step - FRAME_GAP;
  // 屏幕坐标独立于播放帧、缩放和横向滚动；只有鼠标拖动才能改白线位置。
  const [playheadX, setPlayheadX] = useState(TRACK_PADDING + (BASE_FRAME_STEP - FRAME_GAP) / 2);
  const total = indices.length;
  const max = Math.max(0, total - 1);
  const clampedCursor = Math.min(max, Math.max(0, cursor));
  const contentWidth = Math.max(TRACK_PADDING * 2, TRACK_PADDING * 2 + total * step - FRAME_GAP);
  const syncedLeftRef = useRef(0);
  const scrollSeekRef = useRef<number | null>(null);
  const seekTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastScrollSeekAtRef = useRef(0);
  // 胶片在白线下滚动时，黄框（当前帧）跟着白线下的那一帧走：
  // 节流而不是去抖——首次立即跟上，之后每 SCROLL_SEEK_INTERVAL 最多一次，停下时补最后一帧；
  // 逐格都取会连发全帧 RPC + 整树重渲染。
  const seekUnderPlayhead = (left: number): void => {
    if (disabled || total === 0) return;
    const position = Math.min(max, Math.max(0, Math.floor((left + playheadX - TRACK_PADDING) / step)));
    if (scrollSeekRef.current === position) return;
    scrollSeekRef.current = position;
    if (seekTimerRef.current !== null) clearTimeout(seekTimerRef.current);
    const fire = (): void => {
      seekTimerRef.current = null;
      lastScrollSeekAtRef.current = performance.now();
      onSeek(position);
    };
    const wait = SCROLL_SEEK_INTERVAL - (performance.now() - lastScrollSeekAtRef.current);
    if (wait <= 0) fire();
    else seekTimerRef.current = setTimeout(fire, wait);
  };
  const browseScroll = (left: number): void => {
    // 回放时滚动是我们自己驱动的：浏览器把小数 scrollLeft 取整后回报的 scroll 事件
    // 不能当成用户浏览，否则会 seek 并把回放停掉。
    if (playing) return;
    if (Math.abs(left - syncedLeftRef.current) < 1) return;
    syncScroll(left);
    seekUnderPlayhead(left);
  };
  useEffect(
    () => () => {
      if (seekTimerRef.current !== null) clearTimeout(seekTimerRef.current);
    },
    [],
  );

  const syncScroll = useCallback((left: number): void => {
    const track = trackRef.current;
    const scrollbar = scrollRef.current;
    if (!track || !scrollbar) return;
    syncedLeftRef.current = left;
    track.scrollLeft = left;
    if (scrollbar.scrollLeft !== left) scrollbar.scrollLeft = left;
    const width = track.clientWidth || 800;
    // 亚像素滚动直接交给浏览器；只有跨过一个格子才重新渲染虚拟窗口。
    setViewport((previous) =>
      Math.floor(previous.left / stepRef.current) === Math.floor(left / stepRef.current) &&
      previous.width === width
        ? previous
        : { left, width },
    );
  }, []);

  useLayoutEffect(() => {
    if (zoomLeftRef.current === null) return;
    syncScroll(zoomLeftRef.current);
    zoomLeftRef.current = null;
  }, [step, syncScroll]);

  useEffect(() => {
    const element = trackRef.current;
    if (!element) return;
    const measure = (): void => syncScroll(element.scrollLeft);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [syncScroll]);

  useEffect(() => {
    syncScroll(0);
  }, [recordingId, syncScroll]);

  useEffect(() => {
    const element = trackRef.current;
    if (!element) return;
    const zoom = (event: WheelEvent): void => {
      if (!event.ctrlKey) return;
      event.preventDefault();
      const delta = event.deltaY || event.deltaX;
      if (!delta || total === 0) return;
      const normalizedDelta = delta * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 800 : 1);
      const previousStep = stepRef.current;
      const nextStep = Math.min(
        MAX_FRAME_STEP,
        Math.max(MIN_FRAME_STEP, previousStep * Math.exp(-normalizedDelta * 0.002)),
      );
      if (nextStep === previousStep) return;
      const width = element.clientWidth || 800;
      const pointerX = Math.min(width, Math.max(0, event.clientX - element.getBoundingClientRect().left));
      const anchor = (element.scrollLeft + pointerX - TRACK_PADDING) / previousStep;
      const nextWidth = TRACK_PADDING * 2 + total * nextStep - FRAME_GAP;
      zoomLeftRef.current = Math.max(
        0,
        Math.min(Math.max(0, nextWidth - width), TRACK_PADDING + anchor * nextStep - pointerX),
      );
      stepRef.current = nextStep;
      setStep(nextStep);
    };
    element.addEventListener('wheel', zoom, { passive: false });
    return () => element.removeEventListener('wheel', zoom);
  }, [total]);

  useEffect(() => {
    const element = trackRef.current;
    // 录制只追加帧，不追赶末尾、不抢走用户正在浏览的位置；回放由下面的跟随逻辑负责。
    if (recording || playing || !element || element.clientWidth === 0) return;
    const left = TRACK_PADDING + clampedCursor * stepRef.current;
    const right = left + stepRef.current - FRAME_GAP + TRACK_PADDING;
    if (left < element.scrollLeft) syncScroll(Math.max(0, left - TRACK_PADDING));
    else if (right > element.scrollLeft + element.clientWidth) syncScroll(right - element.clientWidth);
    // 帧数增长不应触发自动跟随，只有明确选帧/播放推进才滚动。
  }, [clampedCursor, recordingId, recording, playing, syncScroll]);

  // 回放：白线（屏幕位置由鼠标决定）不动，胶片在它下面匀速滚动，让当前帧始终对着白线。
  // 一帧一帧跳会顿，所以在两帧之间用 rAF 线性插值滚动位置；片头/片尾滚不动时黄框自己走到白线。
  useLayoutEffect(() => {
    const element = trackRef.current;
    if (!playing || !element || element.clientWidth === 0) return;
    const maxScroll = Math.max(0, contentWidth - element.clientWidth);
    const target = Math.min(
      maxScroll,
      Math.max(0, TRACK_PADDING + clampedCursor * step + frameWidth / 2 - playheadX),
    );
    const from = element.scrollLeft;
    if (from === target || typeof requestAnimationFrame === 'undefined') {
      syncScroll(target);
      return;
    }
    const startedAt = performance.now();
    const duration = 1000 / playbackFps;
    let handle = 0;
    const tick = (now: number): void => {
      const progress = Math.min(1, Math.max(0, (now - startedAt) / duration));
      syncScroll(from + (target - from) * progress);
      if (progress < 1) handle = requestAnimationFrame(tick);
    };
    handle = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(handle);
  }, [playing, clampedCursor, step, frameWidth, contentWidth, playheadX, playbackFps, syncScroll]);

  const firstVisible = Math.max(0, Math.floor(viewport.left / step) - OVERSCAN);
  const lastVisible = Math.min(total, Math.ceil((viewport.left + viewport.width) / step) + OVERSCAN);
  const cells = [];
  for (let position = firstVisible; position < lastVisible; position += 1) {
    const frame = indices[position];
    if (frame !== undefined) cells.push({ frame, position });
  }

  const annotationsByFrame = useMemo(() => {
    const grouped = new Map<number, TimelineAnnotation[]>();
    for (const annotation of annotations ?? []) {
      const group = grouped.get(annotation.frameIndex);
      if (group) group.push(annotation);
      else grouped.set(annotation.frameIndex, [annotation]);
    }
    return grouped;
  }, [annotations]);

  // 缩略图缓存是外部 store：只有时间轴订阅它的版本，编辑器其它部分不跟着重渲染。
  useFrameMediaVersion(media);
  useEffect(() => {
    for (let position = firstVisible; position < lastVisible; position += 1) {
      const frame = indices[position];
      if (frame !== undefined) media.requestThumb(frame, recordingId);
    }
  }, [firstVisible, lastVisible, indices, media, recordingId]);

  const positionAt = (clientX: number): number | null => {
    const element = trackRef.current;
    if (!element) return null;
    const x = clientX - element.getBoundingClientRect().left + element.scrollLeft - TRACK_PADDING;
    return Math.min(max, Math.max(0, Math.floor(x / step)));
  };
  const seekAt = (clientX: number): void => {
    const element = trackRef.current;
    if (!element || disabled || total === 0) return;
    const next = positionAt(clientX);
    if (next === null) return;
    const x = clientX - element.getBoundingClientRect().left;
    setPlayheadX(
      Math.min((element.clientWidth || viewport.width) - TRACK_PADDING, Math.max(TRACK_PADDING, x)),
    );
    if (lastSeekRef.current === next) return;
    lastSeekRef.current = next;
    onSeek(next);
  };
  const selectRange = (from: number, to: number): void => {
    const start = Math.min(from, to);
    const end = Math.max(from, to);
    const positions: number[] = [];
    for (let position = start; position <= end; position += 1) positions.push(position);
    onSelectionChange?.(positions);
  };

  // 时间轴：在刻度上拖动 = 移动播放头；在录像轨上拖动 = 框选一段（像剪辑软件）。
  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (disabled || total === 0 || event.button !== 0) return;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    draggingRef.current = true;
    lastSeekRef.current = null;
    const position = positionAt(event.clientX);
    downRef.current = position === null ? null : { position, moved: false };
    if (position === null) return;
  };
  const endDrag = (): void => {
    draggingRef.current = false;
    lastSeekRef.current = null;
    downRef.current = null;
    rangeDragRef.current = null;
  };
  const startRangeDrag = (event: ReactPointerEvent<HTMLButtonElement>, edge: 'start' | 'end'): void => {
    event.stopPropagation();
    if (
      disabled ||
      !onSelectionChange ||
      selectionStart === null ||
      selectionEnd === null ||
      event.button !== 0
    )
      return;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    rangeDragRef.current = { edge, anchor: edge === 'start' ? selectionEnd : selectionStart };
  };
  const resizeRange = (event: ReactPointerEvent<HTMLButtonElement>): void => {
    const drag = rangeDragRef.current;
    const position = positionAt(event.clientX);
    if (!drag || position === null || disabled) return;
    selectRange(
      drag.anchor,
      drag.edge === 'start' ? Math.min(position, drag.anchor) : Math.max(position, drag.anchor),
    );
  };
  /** 刻度尺：拖动只移动播放头，不产生选区。 */
  const onRulerPointerDown = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (disabled || total === 0 || event.button !== 0) return;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    draggingRef.current = true;
    lastSeekRef.current = null;
    downRef.current = null;
    seekAt(event.clientX);
  };
  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    if (disabled || total === 0) return;
    // 有选区删选区；没有选区由调用方删当前帧。
    if ((event.key === 'Delete' || event.key === 'Backspace') && onDeleteSelection) {
      event.preventDefault();
      onDeleteSelection?.();
      return;
    }
    if (event.key === ' ' && onTogglePlay) {
      event.preventDefault();
      onTogglePlay();
      return;
    }
    if (event.key === 'Escape' && selection?.length) {
      event.preventDefault();
      onSelectionChange?.([]);
      return;
    }
    const next =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? max
          : event.key === 'ArrowLeft'
            ? Math.max(0, clampedCursor - 1)
            : event.key === 'ArrowRight'
              ? Math.min(max, clampedCursor + 1)
              : null;
    if (next !== null) {
      event.preventDefault();
      onSeek(next);
    }
  };
  const currentFrame = indices[clampedCursor];
  const selectedPositions = useMemo(() => new Set(selection ?? []), [selection]);
  const selectionStart = selection?.length ? Math.min(...selection) : null;
  const selectionEnd = selection?.length ? Math.max(...selection) : null;
  const timecode = (position: number): string => {
    if (!fps || fps <= 0) return `${position + 1} 帧`;
    const totalSeconds = position / fps;
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = Math.floor(totalSeconds % 60);
    const frames = Math.round((totalSeconds - Math.floor(totalSeconds)) * fps);
    return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}.${String(frames).padStart(2, '0')}`;
  };

  return (
    <div
      data-testid="yolo-frame-timeline"
      className="flex h-full min-h-0 min-w-0 select-none flex-col border border-line bg-canvas"
    >
      <div className="flex min-h-0 flex-1">
        {/* 单条录像胶片，标注状态直接叠在对应帧上。 */}
        <div className="relative min-h-0 min-w-0 flex-1 overflow-hidden">
          <div
            ref={trackRef}
            role="slider"
            tabIndex={disabled ? -1 : 0}
            aria-label="帧时间轴"
            aria-disabled={disabled || total === 0}
            aria-valuemin={0}
            aria-valuemax={max}
            aria-valuenow={clampedCursor}
            aria-valuetext={currentFrame === undefined ? '无帧' : `第 ${currentFrame} 帧`}
            data-testid="yolo-timeline-track"
            onScroll={(event) => browseScroll(event.currentTarget.scrollLeft)}
            onKeyDown={onKeyDown}
            onWheel={(event) => {
              if (event.ctrlKey || !trackRef.current) return;
              event.preventDefault();
              const width = trackRef.current.clientWidth || viewport.width;
              const delta =
                (event.deltaX || event.deltaY) *
                (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? width : 1);
              browseScroll(
                Math.max(0, Math.min(Math.max(0, contentWidth - width), trackRef.current.scrollLeft + delta)),
              );
            }}
            className="relative h-full min-h-0 min-w-0 overflow-hidden focus-visible:outline-1 focus-visible:outline-brand"
          >
            <div
              data-testid="yolo-timeline-content"
              className="relative h-full min-w-full"
              style={{ width: contentWidth }}
            >
              <div
                data-testid="yolo-timeline-ruler"
                className="absolute inset-x-0 top-0 z-20 h-5 cursor-ew-resize border-b border-line bg-panel text-[10px] tabular-nums text-faint"
                onPointerDown={onRulerPointerDown}
                onPointerMove={(event) => {
                  if (draggingRef.current) seekAt(event.clientX);
                }}
                onPointerUp={endDrag}
                onPointerCancel={endDrag}
              >
                {cells
                  .filter(({ position }) => position % Math.max(1, Math.ceil(120 / step)) === 0)
                  .map(({ frame, position }) => (
                    <span
                      key={frame}
                      className="pointer-events-none absolute top-0 h-full border-l border-line pl-1"
                      style={{ left: TRACK_PADDING + position * step }}
                    >
                      {timecode(position)}
                    </span>
                  ))}
              </div>
              <div
                data-testid="yolo-timeline-filmstrip"
                aria-label="录像轨"
                className="absolute inset-x-0 top-6 bottom-1 border-b border-line"
              >
                {cells.map(({ frame, position }) => {
                  const url = media.getThumb(frameMediaKey(frame, recordingId));
                  const frameAnnotations = showAnnotationTrack ? annotationsByFrame.get(frame) : undefined;
                  const firstAnnotation = frameAnnotations?.[0];
                  const annotationDescription = frameAnnotations
                    ? `第 ${frame} 帧 · 已标注 ${frameAnnotations.length} 项：${frameAnnotations.map(({ label }) => label).join('、')}`
                    : '';
                  return (
                    <div
                      key={`${recordingId ?? 'buffer'}:${frame}`}
                      data-testid="yolo-timeline-thumb"
                      data-position={position}
                      data-selected={position === clampedCursor}
                      data-picked={selectedPositions.has(position)}
                      title={`第 ${frame} 帧`}
                      className="absolute inset-y-0 overflow-hidden border-r border-canvas/60 bg-raised"
                      style={{ left: TRACK_PADDING + position * step, width: frameWidth }}
                    >
                      {url ? (
                        // 缩略图是引擎降采样后的小图（长边 160），用 <img> 而不是
                        // background-image：解码尺寸小、可以惰性加载，也不再整帧占内存。
                        <img
                          src={url}
                          alt=""
                          aria-hidden="true"
                          draggable={false}
                          decoding="async"
                          loading="lazy"
                          className="absolute inset-0 h-full w-full object-contain"
                        />
                      ) : null}
                      {position === clampedCursor ? (
                        <span
                          data-testid="yolo-timeline-active-frame-border"
                          aria-hidden="true"
                          className="pointer-events-none absolute inset-0 z-20 border border-amber-400"
                        />
                      ) : null}
                      {firstAnnotation && frameAnnotations ? (
                        <>
                          <span
                            data-testid="yolo-timeline-annotation-stripe"
                            aria-hidden="true"
                            className="pointer-events-none absolute inset-x-0 top-0 h-0.5 bg-confirmed"
                          />
                          <button
                            type="button"
                            data-testid={`yolo-timeline-annotation-${firstAnnotation.id}`}
                            data-position={position}
                            aria-label={annotationDescription}
                            title={annotationDescription}
                            disabled={disabled}
                            onPointerDown={(event) => event.stopPropagation()}
                            onKeyDown={(event) => event.stopPropagation()}
                            onClick={(event) => {
                              event.stopPropagation();
                              onSelectAnnotation?.(firstAnnotation.id);
                            }}
                            className="absolute top-0.5 right-0 z-10 flex h-6 min-w-6 items-center justify-center gap-0.5 bg-panel px-1 text-[10px] font-medium tabular-nums text-confirmed hover:bg-raised focus-visible:outline-1 focus-visible:-outline-offset-1 focus-visible:outline-brand disabled:cursor-not-allowed disabled:opacity-50"
                          >
                            <Check className="size-3 shrink-0" aria-hidden="true" />
                            <span aria-hidden="true">{frameAnnotations.length}</span>
                          </button>
                        </>
                      ) : null}
                    </div>
                  );
                })}
              </div>
              {selectionStart !== null && selectionEnd !== null ? (
                <div
                  data-testid="yolo-timeline-selection"
                  className="pointer-events-none absolute z-[9] rounded-[1px] border border-brand bg-brand/20"
                  style={{
                    left: TRACK_PADDING + selectionStart * step - 1,
                    width: (selectionEnd - selectionStart + 1) * step + 1,
                    top: 22,
                    bottom: 2,
                  }}
                >
                  {(['start', 'end'] as const).map((edge) => (
                    <button
                      key={edge}
                      type="button"
                      data-testid={`yolo-timeline-selection-${edge}`}
                      aria-label={edge === 'start' ? '调整选区起点' : '调整选区终点'}
                      title={edge === 'start' ? '拖动调整选区起点' : '拖动调整选区终点'}
                      disabled={disabled || !onSelectionChange}
                      onPointerDown={(event) => startRangeDrag(event, edge)}
                      onPointerMove={resizeRange}
                      onPointerUp={endDrag}
                      onPointerCancel={endDrag}
                      onLostPointerCapture={endDrag}
                      onKeyDown={(event) => {
                        event.stopPropagation();
                        if (disabled || !onSelectionChange) return;
                        const direction = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0;
                        if (!direction) return;
                        event.preventDefault();
                        if (edge === 'start')
                          selectRange(
                            Math.min(selectionEnd, Math.max(0, selectionStart + direction)),
                            selectionEnd,
                          );
                        else
                          selectRange(
                            selectionStart,
                            Math.max(selectionStart, Math.min(max, selectionEnd + direction)),
                          );
                      }}
                      className={cn(
                        'pointer-events-auto absolute inset-y-0 z-10 flex w-6 touch-none items-center justify-center cursor-ew-resize hover:bg-brand/20 focus-visible:outline-1 focus-visible:-outline-offset-1 focus-visible:outline-brand disabled:cursor-not-allowed disabled:opacity-50',
                        edge === 'start' ? '-left-3' : '-right-3',
                      )}
                    >
                      <span aria-hidden="true" className="h-6 w-1 rounded-[1px] bg-brand" />
                    </button>
                  ))}
                </div>
              ) : null}
              {total === 0 ? (
                <span className="pointer-events-none absolute inset-x-0 top-6 bottom-1 flex items-center justify-center text-badge text-faint">
                  还没有录制 · 点录制开始
                </span>
              ) : null}
              <div
                data-testid="yolo-timeline-hit"
                className={cn(
                  'absolute inset-x-0 top-6 bottom-1 touch-pan-x',
                  disabled ? 'cursor-not-allowed' : 'cursor-pointer',
                )}
                onPointerDown={onPointerDown}
                onPointerMove={(event) => {
                  if (!draggingRef.current) return;
                  const down = downRef.current;
                  const position = positionAt(event.clientX);
                  if (!down || position === null) return;
                  if (position !== down.position) {
                    // 在录像轨上拖动 = 框选一段（像剪辑软件拉选择框）
                    down.moved = true;
                    selectRange(down.position, position);
                  }
                }}
                onPointerUp={(event) => {
                  const down = downRef.current;
                  if (!disabled && down && !down.moved) {
                    // Shift+点击：只选这一帧；已有选区时把它并进选区（单帧也能删除）。
                    if (event.shiftKey && onSelectionChange)
                      selectRange(
                        selectionStart === null ? down.position : Math.min(selectionStart, down.position),
                        selectionEnd === null ? down.position : Math.max(selectionEnd, down.position),
                      );
                    onSeek(down.position);
                  }
                  endDrag();
                }}
                onPointerCancel={endDrag}
              />
            </div>
          </div>
          {/* 白线固定在时间轴视口坐标里（不随胶片滚动偏移），仍被外层 overflow-hidden 裁住，
              不会伸到时间轴外面的按钮/其它页签上。 */}
          {total > 0 ? (
            <div
              data-testid="yolo-timeline-playhead"
              aria-hidden="true"
              className="absolute inset-y-0 z-30 w-px bg-white"
              style={{ left: playheadX }}
            >
              <div
                data-testid="yolo-timeline-playhead-handle"
                title="拖动白线定位画面"
                className="absolute inset-y-0 -left-2 w-4 cursor-ew-resize touch-none"
                onPointerDown={onRulerPointerDown}
                onPointerMove={(event) => {
                  if (draggingRef.current && !downRef.current) seekAt(event.clientX);
                }}
                onPointerUp={endDrag}
                onPointerCancel={endDrag}
              >
                <span className="absolute left-1 top-0 h-2 w-2 bg-white" />
              </div>
            </div>
          ) : null}
        </div>
      </div>
      <div
        ref={scrollRef}
        data-testid="yolo-timeline-scrollbar"
        aria-label="横向浏览录制帧"
        className="h-4 shrink-0 overflow-x-scroll overflow-y-hidden border-t border-line bg-panel"
        onScroll={(event) => browseScroll(event.currentTarget.scrollLeft)}
      >
        <div className="h-px" style={{ width: contentWidth }} />
      </div>
      <input
        type="range"
        min={0}
        max={max}
        step={1}
        value={clampedCursor}
        data-testid={sliderTestId}
        aria-label="帧进度"
        disabled={disabled || total === 0}
        onChange={(event) => onSeek(Number(event.target.value))}
        className="sr-only"
      />
    </div>
  );
});
