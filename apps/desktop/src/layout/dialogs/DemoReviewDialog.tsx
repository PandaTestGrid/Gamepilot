/** 示范回放：左侧选数据集，右侧逐帧看画面 + 当时记录的动作。 */
import { ChevronLeft, ChevronRight, Maximize2, Minimize2, Minus, Square, X } from 'lucide-react';
import {
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';

import { decodeAction } from '@/lib/ai/demo-action-labels';
import { DemoTrailMap } from '@/layout/dialogs/DemoTrailMap';
import { useDemoReplayStore } from '@/stores/demoReplay.store';
import { useDemoReviewStore } from '@/stores/demoReview.store';
import { useDeviceStore } from '@/stores/device.store';
import { useGameProfileStore } from '@/stores/gameProfile.store';
import { useKeyboardMapStore } from '@/stores/keyboardMap.store';

export function DemoReviewDialog(): ReactNode {
  const open = useDemoReviewStore((state) => state.open);
  const loading = useDemoReviewStore((state) => state.loading);
  const error = useDemoReviewStore((state) => state.error);
  const datasets = useDemoReviewStore((state) => state.datasets);
  const selected = useDemoReviewStore((state) => state.selected);
  const samples = useDemoReviewStore((state) => state.samples);
  const frameIndex = useDemoReviewStore((state) => state.frameIndex);
  const image = useDemoReviewStore((state) => state.image);
  const close = useDemoReviewStore((state) => state.closeDialog);
  const select = useDemoReviewStore((state) => state.selectDataset);
  const showFrame = useDemoReviewStore((state) => state.showFrame);
  const replay = useDemoReplayStore((state) => state.replay);
  const stopReplay = useDemoReplayStore((state) => state.stopReplay);
  const replaying = useDemoReplayStore((state) => state.replaying);
  const replayProgress = useDemoReplayStore((state) => state.progress);
  const replayError = useDemoReplayStore((state) => state.error);
  const playing = useDemoReviewStore((state) => state.playing);
  const play = useDemoReviewStore((state) => state.play);
  const pause = useDemoReviewStore((state) => state.pause);

  const profile = useGameProfileStore(
    (state) => state.profiles.find((item) => item.id === state.activeId) ?? null,
  );
  const deviceId = useDeviceStore((state) => state.activeId);
  const buttons = useMemo(() => profile?.buttons ?? [], [profile]);
  const sample = samples[frameIndex];
  const decoded = useMemo(() => (sample ? decodeAction(sample.action, buttons) : null), [sample, buttons]);
  const trail = useMemo(
    () => samples.map((item) => decodeAction(item.action, buttons).vector),
    [samples, buttons],
  );

  // 按当前映射高亮真正按下的键；换帧/关闭都要清掉，避免残留高亮。
  useEffect(() => {
    const map = useKeyboardMapStore.getState();
    if (!open || !decoded || !deviceId || !profile) {
      map.clearAiFeedback('demo-review');
      return;
    }
    map.setAiFeedback({
      owner: 'demo-review',
      deviceId,
      profileId: profile.id,
      keys: decoded.keys,
      vector: decoded.vector,
    });
    return () => useKeyboardMapStore.getState().clearAiFeedback('demo-review');
  }, [open, decoded, deviceId, profile]);

  const [mode, setMode] = useState<'normal' | 'max' | 'min'>('normal');
  const [position, setPosition] = useState(() => ({
    x: Math.max(12, window.innerWidth - 740),
    y: 96,
  }));
  const dragOffset = useRef<{ dx: number; dy: number } | null>(null);
  const onDragStart = (event: ReactPointerEvent<HTMLDivElement>): void => {
    // 按钮上按下不能抢指针捕获，否则关闭按钮收不到 click（点了没反应）。
    if (event.target instanceof HTMLElement && event.target.closest('button')) return;
    dragOffset.current = { dx: event.clientX - position.x, dy: event.clientY - position.y };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const onDragMove = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const offset = dragOffset.current;
    if (!offset) return;
    setPosition({
      x: Math.min(Math.max(0, event.clientX - offset.dx), Math.max(0, window.innerWidth - 160)),
      y: Math.min(Math.max(0, event.clientY - offset.dy), Math.max(0, window.innerHeight - 60)),
    });
  };
  const onDragEnd = (): void => {
    dragOffset.current = null;
  };

  if (!open) return null;
  const step = (delta: number): void => {
    const next = frameIndex + delta;
    if (next >= 0 && next < samples.length) void showFrame(next);
  };

  return createPortal(
    <div
      role="dialog"
      aria-label="示范回放"
      data-testid="demo-review-dialog"
      data-mode={mode}
      style={mode === 'max' ? undefined : { left: position.x, top: position.y }}
      className={`fixed z-[9999] flex flex-col overflow-hidden rounded-sm border border-line bg-panel shadow-lg ${
        mode === 'max' ? 'inset-0 h-full w-full' : 'w-[min(720px,86vw)]'
      } ${mode === 'min' ? 'h-auto' : mode === 'max' ? '' : 'h-[min(460px,72vh)]'}`}
    >
      <div className="flex shrink-0 items-center gap-1.5 border-b border-line px-2 py-1 text-[11px] text-dim">
        {/* 只有这块是拖拽手柄：按钮不放在里面，避免抢指针导致点不动。 */}
        <div
          onPointerDown={onDragStart}
          onPointerMove={onDragMove}
          onPointerUp={onDragEnd}
          className="flex min-w-0 flex-1 cursor-move items-center gap-1.5"
        >
          示范回放
          <span className="min-w-0 flex-1 truncate text-[10px] text-faint">{selected ?? ''}</span>
        </div>
        <button
          type="button"
          aria-label={mode === 'min' ? '还原' : '最小化'}
          data-testid={mode === 'min' ? 'demo-review-restore' : 'demo-review-minimize'}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={() => setMode(mode === 'min' ? 'normal' : 'min')}
          className="cursor-pointer text-faint hover:text-fg"
        >
          {mode === 'min' ? <Square className="size-3" /> : <Minus className="size-3" />}
        </button>
        <button
          type="button"
          aria-label={mode === 'max' ? '还原大小' : '最大化'}
          data-testid={mode === 'max' ? 'demo-review-unmaximize' : 'demo-review-maximize'}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={() => setMode(mode === 'max' ? 'normal' : 'max')}
          className="cursor-pointer text-faint hover:text-fg"
        >
          {mode === 'max' ? <Minimize2 className="size-3" /> : <Maximize2 className="size-3" />}
        </button>
        <button
          type="button"
          aria-label="关闭"
          onPointerDown={(event) => event.stopPropagation()}
          onClick={close}
          className="cursor-pointer text-faint hover:text-fg"
        >
          <X className="size-3" />
        </button>
      </div>
      <div className={mode === 'min' ? 'hidden' : 'flex min-h-0 flex-1'}>
        <aside className="flex w-44 shrink-0 flex-col border-r border-line">
          <div className="min-h-0 flex-1 overflow-auto p-1">
            {loading ? <p className="p-2 text-[10px] text-faint">读取中…</p> : null}
            {!loading && datasets.length === 0 ? (
              <p className="p-2 text-[10px] text-faint">还没有录制</p>
            ) : null}
            {datasets.map((item) => (
              <button
                key={item.datasetId}
                type="button"
                data-testid={`demo-review-item-${item.datasetId}`}
                onClick={() => void select(item.datasetId)}
                className={`block w-full truncate rounded-sm px-1.5 py-1 text-left text-badge ${
                  selected === item.datasetId ? 'bg-bg-active text-fg' : 'text-dim hover:bg-bg-hover'
                }`}
              >
                {item.task.trim() || new Date(item.startedAt * 1000).toLocaleString()} · {item.count}
              </button>
            ))}
          </div>
        </aside>
        <section className="flex min-w-0 flex-1 flex-col">
          <div className="flex items-center gap-1.5 border-b border-line px-2 py-1">
            <button
              type="button"
              aria-label="上一帧"
              data-testid="demo-review-prev"
              disabled={frameIndex <= 0}
              onClick={() => step(-1)}
              className="rounded-sm p-0.5 text-dim hover:bg-bg-hover disabled:opacity-30"
            >
              <ChevronLeft className="size-3.5" />
            </button>
            <button
              type="button"
              aria-label="下一帧"
              data-testid="demo-review-next"
              disabled={frameIndex >= samples.length - 1}
              onClick={() => step(1)}
              className="rounded-sm p-0.5 text-dim hover:bg-bg-hover disabled:opacity-30"
            >
              <ChevronRight className="size-3.5" />
            </button>
            <button
              type="button"
              data-testid={playing ? 'demo-review-pause' : 'demo-review-play'}
              onClick={playing ? pause : play}
              disabled={samples.length < 2}
              className="rounded-sm border border-line px-1.5 py-0.5 text-[10px] text-fg hover:bg-bg-hover disabled:opacity-30"
            >
              {playing ? '暂停' : '播放'}
            </button>
            <span data-testid="demo-review-position" className="text-[10px] text-faint">
              {samples.length ? `${frameIndex + 1} / ${samples.length}` : '0 / 0'}
            </span>
            <button
              type="button"
              data-testid={replaying ? 'demo-replay-stop' : 'demo-replay-start'}
              onClick={replaying ? stopReplay : () => void replay()}
              disabled={samples.length === 0}
              className="rounded-sm border border-line px-1.5 py-0.5 text-[10px] text-fg hover:bg-bg-hover disabled:opacity-30"
            >
              {replaying ? `停止重放 ${replayProgress}` : '重放到设备'}
            </button>
            {replayError ? <span className="truncate text-[10px] text-failed">{replayError}</span> : null}
            <span data-testid="demo-review-labels" className="min-w-0 flex-1 truncate text-[10px] text-fg">
              {decoded?.labels.join(' / ') ?? ''}
            </span>
          </div>
          <div className="flex min-h-0 flex-1 items-center justify-center bg-canvas p-2">
            {error ? (
              <p className="text-badge text-failed">{error}</p>
            ) : image ? (
              <img src={image} alt="示范画面" className="max-h-full max-w-full object-contain" />
            ) : (
              <p className="text-[10px] text-faint">选一段示范</p>
            )}
          </div>
          {trail.length > 1 ? (
            <div className="border-t border-line px-2 py-1">
              <DemoTrailMap vectors={trail} width={180} height={96} />
            </div>
          ) : null}
        </section>
      </div>
    </div>,
    document.body,
  );
}
