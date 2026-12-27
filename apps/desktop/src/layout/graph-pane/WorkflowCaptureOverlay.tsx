import { Loader2, RefreshCw, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';

import { DraftForm } from '@/features/device/record/DraftForm';
import { commitClickCoordPick } from '@/lib/flow/flow-click-coord-pick';
import { commitClickRegionPick } from '@/lib/flow/flow-click-region-pick';
import { commitSwipePick } from '@/lib/flow/flow-swipe-pick';
import { isSwipeGesture } from '@/lib/input/touch-gesture';
import { captureNavFrame, projectGet, projectSet } from '@/lib/rpc';
import { workflowRootKey } from '@/lib/workflow/workflow-root';
import { useDeviceStore } from '@/stores/device.store';
import { useToastStore } from '@/stores/toast.store';
import { useUiStore } from '@/stores/ui.store';

export type StaticCaptureMode = 'marquee' | 'pick' | 'click-region' | 'click-coord' | 'swipe';

interface Shot {
  readonly image: string;
  readonly width: number;
  readonly height: number;
}

interface Box {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

async function withWorkflowRoot(root: string, task: () => Promise<void>): Promise<void> {
  const previous = await projectGet();
  const same = workflowRootKey(previous.root) === workflowRootKey(root);
  if (!same) {
    await projectSet(root, false);
  }
  try {
    await task();
  } finally {
    if (!same && previous.root) {
      await projectSet(previous.root, false).catch(() => undefined);
    }
  }
}

function rectBetween(
  start: readonly [number, number],
  end: readonly [number, number],
): readonly [number, number, number, number] {
  return [
    Math.min(start[0], end[0]),
    Math.min(start[1], end[1]),
    Math.abs(end[0] - start[0]),
    Math.abs(end[1] - start[1]),
  ];
}

/**
 * 独立工作流窗口里的录制面：抓一张当前截图，在静态图上框选/点选/拖滑动，
 * 不依赖主窗口或独立画面窗口；确认后由本窗口自己的工作流逻辑落盘。
 */
export function WorkflowCaptureOverlay({
  workflowRoot,
  deviceId,
  mode,
}: {
  workflowRoot: string;
  deviceId: string;
  mode: StaticCaptureMode;
}): ReactNode {
  const device = useDeviceStore((state) => state.devices.find((item) => item.id === deviceId));
  const draft = useUiStore((state) => state.draft);
  const pickSize = useUiStore((state) => state.pickSize);
  const swipeMode = useUiStore((state) => state.pendingFlowSwipeMode);
  const [shot, setShot] = useState<Shot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [box, setBox] = useState<Box | null>(null);
  const [stageOrigin, setStageOrigin] = useState<{ left: number; top: number } | null>(null);
  const [selection, setSelection] = useState<readonly [number, number, number, number] | null>(null);
  const [trace, setTrace] = useState<readonly [number, number][]>([]);
  const stageRef = useRef<HTMLDivElement>(null);
  const dragStart = useRef<[number, number] | null>(null);
  const dragPoints = useRef<[number, number][]>([]);
  const dragStartedAt = useRef(0);

  const loadShot = useCallback(async (): Promise<void> => {
    setLoading(true);
    setError('');
    try {
      const value = await captureNavFrame(deviceId);
      setShot({ image: value.image, width: value.width, height: value.height });
      setSelection(null);
      setTrace([]);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setLoading(false);
    }
  }, [deviceId]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadShot();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [loadShot]);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage || !shot) {
      return;
    }
    const measure = (): void => {
      const rect = stage.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const scale = Math.min(rect.width / shot.width, rect.height / shot.height);
      const width = shot.width * scale;
      const height = shot.height * scale;
      setBox({
        left: (rect.width - width) / 2,
        top: (rect.height - height) / 2,
        width,
        height,
      });
      setStageOrigin({ left: rect.left, top: rect.top });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(stage);
    window.addEventListener('resize', measure);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [shot]);

  const toNormalized = (
    clientX: number,
    clientY: number,
    clamp: boolean,
  ): [number, number] | null => {
    const stage = stageRef.current;
    if (!stage || !box) return null;
    const rect = stage.getBoundingClientRect();
    let x = (clientX - rect.left - box.left) / box.width;
    let y = (clientY - rect.top - box.top) / box.height;
    if (x < 0 || x > 1 || y < 0 || y > 1) {
      if (!clamp) return null;
      x = Math.min(1, Math.max(0, x));
      y = Math.min(1, Math.max(0, y));
    }
    return [x, y];
  };

  const clearDrag = (): void => {
    dragStart.current = null;
    dragPoints.current = [];
    setSelection(null);
    setTrace([]);
  };

  const apply = async (
    task: () => Promise<void>,
    clearAfter: boolean,
  ): Promise<void> => {
    try {
      await task();
      if (clearAfter) {
        useUiStore.getState().cancelCaptureTools();
      }
    } catch (cause) {
      useToastStore.getState().push(
        `录制写入失败：${cause instanceof Error ? cause.message : String(cause)}`,
      );
    }
  };

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (draft || event.button !== 0 || !shot) return;
    const point = toNormalized(event.clientX, event.clientY, false);
    if (!point) return;
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      /* 测试环境/旧 WebView 不支持 pointer capture */
    }
    dragStart.current = point;
    dragPoints.current = [point];
    dragStartedAt.current = performance.now();
    setSelection(null);
    setTrace(mode === 'swipe' ? [point] : []);
  };

  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>): void => {
    const start = dragStart.current;
    if (!start || !shot) return;
    const point = toNormalized(event.clientX, event.clientY, true);
    if (!point) return;
    if (mode === 'marquee' || mode === 'click-region') {
      setSelection(rectBetween(start, point));
    } else if (mode === 'swipe') {
      const points = dragPoints.current;
      const last = points[points.length - 1];
      if (!last || Math.hypot(point[0] - last[0], point[1] - last[1]) > 0.002) {
        dragPoints.current = [...points, point];
        setTrace(dragPoints.current);
      }
    }
  };

  const onPointerUp = (event: React.PointerEvent<HTMLDivElement>): void => {
    const start = dragStart.current;
    if (!start || !shot) return;
    const point = toNormalized(event.clientX, event.clientY, true) ?? start;
    const resolution: readonly [number, number] = [shot.width, shot.height];
    const ui = useUiStore.getState();
    if (mode === 'click-coord') {
      const stepId = ui.pendingFlowClickCoordStepId;
      clearDrag();
      if (!stepId) return;
      void apply(
        () =>
          withWorkflowRoot(workflowRoot, () =>
            commitClickCoordPick(deviceId, stepId, start[0], start[1], resolution),
          ),
        false,
      );
      return;
    }
    if (mode === 'pick') {
      const [screenW, screenH] = resolution;
      const size = pickSize || 120;
      const pickW = screenW > 0 ? size / screenW : 0.1;
      const pickH = screenH > 0 ? size / screenH : 0.1;
      const rx = Math.min(Math.max(0, start[0] - pickW / 2), Math.max(0, 1 - pickW));
      const ry = Math.min(Math.max(0, start[1] - pickH / 2), Math.max(0, 1 - pickH));
      clearDrag();
      ui.beginDraft({
        rect: [rx, ry, pickW, pickH],
        resolution,
        score: 0,
        mode: 'pick',
        pickCenter: start,
      });
      useUiStore.getState().updateDraft({ deviceId });
      return;
    }
    if (mode === 'click-region') {
      const rect = rectBetween(start, point);
      clearDrag();
      const stepId = ui.pendingFlowClickRegionStepId;
      if (!stepId || rect[2] <= 0.01 || rect[3] <= 0.01) return;
      void apply(
        () =>
          withWorkflowRoot(workflowRoot, () =>
            commitClickRegionPick(deviceId, stepId, rect, resolution),
          ),
        false,
      );
      return;
    }
    if (mode === 'marquee') {
      const rect = rectBetween(start, point);
      clearDrag();
      if (rect[2] <= 0.01 || rect[3] <= 0.01) return;
      ui.beginDraft({ rect, resolution, score: 0, mode: 'marquee' });
      useUiStore.getState().updateDraft({ deviceId });
      return;
    }
    const duration = performance.now() - dragStartedAt.current;
    const pointsForTrack = [...dragPoints.current, point];
    const moved = isSwipeGesture(start, point);
    clearDrag();
    if (!moved) {
      useToastStore.getState().push('录制滑动：请拖出明显的滑动后再松手');
      return;
    }
    const stepId = ui.pendingFlowSwipeStepId;
    if (!stepId) return;
    const track =
      swipeMode === 'track' && pointsForTrack.length >= 3
        ? { path: pointsForTrack, holdMs: 0 }
        : undefined;
    void apply(
      () =>
        withWorkflowRoot(workflowRoot, () =>
          commitSwipePick(deviceId, stepId, start[0], start[1], point[0], point[1], duration, track),
        ),
      false,
    );
  };

  const markerRect = selection ?? draft?.rect ?? null;
  const draftAnchor =
    box && stageOrigin && markerRect
      ? {
          left: stageOrigin.left + box.left + markerRect[0] * box.width,
          top: stageOrigin.top + box.top + markerRect[1] * box.height,
          width: markerRect[2] * box.width,
          height: markerRect[3] * box.height,
        }
      : null;

  return (
    <div
      data-testid="workflow-capture-overlay"
      data-capture-keep
      className="absolute inset-0 z-[80] flex flex-col bg-canvas"
      onPointerDown={(event) => event.stopPropagation()}
    >
      <div className="flex h-8 shrink-0 items-center gap-2 border-b border-line bg-panel px-2 text-panelhead">
        <span className="min-w-0 truncate">{device?.name ?? '录制画面'}</span>
        <div className="flex-1" />
        {draft ? null : (
          <button
            type="button"
            title="重新获取当前画面"
            aria-label="重新获取当前画面"
            onClick={() => void loadShot()}
            className="flex size-6 items-center justify-center rounded-sm text-dim hover:bg-raised hover:text-fg"
          >
            <RefreshCw className="size-3" />
          </button>
        )}
        <button
          type="button"
          title="退出录制"
          aria-label="退出录制"
          onClick={() => useUiStore.getState().cancelCaptureTools()}
          className="flex size-6 items-center justify-center rounded-sm text-dim hover:bg-raised hover:text-fg"
        >
          <X className="size-3.5" />
        </button>
      </div>
      <div
        ref={stageRef}
        data-testid="workflow-capture-stage"
        className={`relative min-h-0 flex-1 overflow-hidden bg-canvas ${
          draft ? '' : 'cursor-crosshair'
        }`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={clearDrag}
      >
        {loading ? (
          <div className="flex h-full items-center justify-center gap-2 text-badge text-dim">
            <Loader2 className="size-3 animate-spin" />
            正在获取当前画面…
          </div>
        ) : error ? (
          <div role="alert" className="flex h-full flex-col items-center justify-center gap-2 p-4 text-body text-failed">
            <span>{error}</span>
            <button
              type="button"
              onClick={() => void loadShot()}
              className="rounded-sm border border-line px-2 py-1 text-badge text-dim hover:text-fg"
            >
              重新获取
            </button>
          </div>
        ) : shot ? (
          <>
            <img
              src={shot.image}
              alt=""
              aria-hidden
              draggable={false}
              className="pointer-events-none absolute inset-0 h-full w-full scale-110 select-none object-cover opacity-30 blur-2xl"
            />
            <img
              src={shot.image}
              alt="当前画面截图"
              draggable={false}
              className="pointer-events-none absolute inset-0 h-full w-full select-none object-contain"
            />
            {box && markerRect ? (
              <div
                className="pointer-events-none absolute border-2 border-brand bg-brand/10"
                style={{
                  left: box.left + markerRect[0] * box.width,
                  top: box.top + markerRect[1] * box.height,
                  width: markerRect[2] * box.width,
                  height: markerRect[3] * box.height,
                }}
              />
            ) : null}
            {box && trace.length > 1 ? (
              <svg className="pointer-events-none absolute inset-0 h-full w-full">
                <polyline
                  fill="none"
                  stroke="var(--brand)"
                  strokeWidth={2}
                  points={trace
                    .map(
                      ([x, y]) =>
                        `${box.left + x * box.width},${box.top + y * box.height}`,
                    )
                    .join(' ')}
                />
              </svg>
            ) : null}
          </>
        ) : null}
        {draft ? <DraftForm deviceId={deviceId} anchor={draftAnchor} /> : null}
      </div>
    </div>
  );
}
