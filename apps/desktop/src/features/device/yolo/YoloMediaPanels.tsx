import {
  ChevronLeft,
  ChevronRight,
  Circle,
  Copy,
  Pause,
  Play,
  Radio,
  RefreshCw,
  SkipBack,
  SkipForward,
  Square,
  Trash2,
} from 'lucide-react';
import { useMemo, useState, type ReactNode } from 'react';

import { FrameTimeline, takeDurationText, type TimelineAnnotation } from '@/features/device/screen/FrameTimeline';
import { useFrameMediaVersion, type FrameMediaStore } from '@/features/device/yolo/dialog/frame-media-store';
import type { ExampleMark } from '@/features/device/yolo/dialog/types';
import { isSampleMark } from '@/features/device/yolo/dialog/types';
import type { RecordingTake } from '@/lib/recording-take';
import { cn } from '@/lib/utils';
import { useSessionStore } from '@/stores/session.store';
import { RecordingDeduplicateControl } from './dialog/RecordingDeduplicateControl';

// 类型本体在 lib/recording-take.ts（lib 不能再反向 import feature）；这里保留旧导出路径给同 feature 内部使用。
export type { RecordingTake };

const PLAYBACK_FPS_OPTIONS = [6, 8, 12, 24] as const;

/**
 * 时间轴头部的“画面 fps”叶子读数：设备帧率每帧都在抖（引擎按交付间隔实时算），
 * 只有这个小组件订阅它，录制面板/时间轴/右栏都不会跟着 30fps 重渲染。
 */
function FrameFpsReadout({ deviceId }: { readonly deviceId: string }): ReactNode {
  const fps = useSessionStore((state) => state.frames[deviceId]?.fps);
  return <>{fps === undefined || !Number.isFinite(fps) ? '—' : fps.toFixed(1)}</>;
}

/** 时间轴上的“已标注帧”分组：优先用标注自己的帧号；老数据没有帧号时，
 * 用缩略图缓存里“这张图属于哪一帧”的线索回退（歧义时不猜）。
 */
function annotationsOf(
  marks: readonly ExampleMark[],
  recordingId: string | undefined,
  indices: readonly number[],
  media: FrameMediaStore,
): TimelineAnnotation[] {
  if (!recordingId) return [];
  const positions = new Set(indices);
  const list: TimelineAnnotation[] = [];
  for (const mark of marks) {
    if (!mark.enabled || isSampleMark(mark)) continue;
    if (mark.recordingId !== undefined && mark.recordingId !== recordingId) continue;
    const frameIndex = mark.frameIndex ?? media.indexForImage(mark.image);
    if (frameIndex === null || !positions.has(frameIndex)) continue;
    list.push({
      id: mark.id,
      frameIndex,
      image: mark.image,
      label: mark.label,
      ...(mark.rect ? { rect: mark.rect } : {}),
    });
  }
  return list;
}

function IconButton({
  testId,
  label,
  title,
  text,
  pressed,
  tone = 'default',
  compact = false,
  disabled = false,
  onClick,
  children,
}: {
  testId?: string;
  label: string;
  title?: string;
  text?: string;
  pressed?: boolean;
  tone?: 'default' | 'brand' | 'danger';
  /** 录制条里用的小号（20px） */
  compact?: boolean;
  disabled?: boolean;
  onClick?: () => void;
  children: ReactNode;
}): ReactNode {
  return (
    <button
      type="button"
      data-testid={testId}
      aria-label={label}
      aria-pressed={pressed}
      title={title ?? label}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        // 与左侧竖栏 RailButton 同一风格：细边框小方块，悬停描边转品牌色
        'flex shrink-0 items-center justify-center rounded-sm border bg-canvas transition-colors focus-visible:outline-1 focus-visible:outline-brand disabled:pointer-events-none disabled:opacity-35',
        text ? 'h-6 gap-1 whitespace-nowrap px-1.5 text-badge' : compact ? 'size-5' : 'size-6',
        pressed
          ? tone === 'danger'
            ? 'border-failed/60 bg-failed/10 text-failed'
            : 'border-brand/60 bg-brand/15 text-brand'
          : tone === 'brand'
            ? 'border-brand/50 text-brand hover:bg-brand/15'
            : tone === 'danger'
              ? 'border-line text-failed hover:border-failed/50 hover:bg-failed/10'
              : 'border-line text-dim hover:border-brand/50 hover:bg-raised hover:text-fg',
      )}
    >
      {children}
      {text ? <span>{text}</span> : null}
    </button>
  );
}

export function YoloPlaybackToolbar({
  running,
  recording,
  following,
  playing,
  cursor,
  total,
  isEditMode,
  playbackFps,
  onSeek,
  onFollow,
  onPlayTake,
  onRefresh,
  onPlaybackFpsChange,
  onCopyMarksToNext,
}: {
  running: boolean;
  recording: boolean;
  following: boolean;
  playing: boolean;
  cursor: number;
  total: number;
  isEditMode: boolean;
  playbackFps: number;
  onSeek: (position: number) => void;
  onFollow: () => void;
  onPlayTake: () => void;
  onRefresh: () => void;
  onPlaybackFpsChange: (fps: number) => void;
  onCopyMarksToNext?: () => void;
}): ReactNode {
  const [frameDraft, setFrameDraft] = useState<string | null>(null);
  const frameText = frameDraft ?? String(cursor + 1);
  const jumpToFrame = (): void => {
    const parsed = Number.parseInt(frameText, 10);
    setFrameDraft(null);
    if (!Number.isFinite(parsed) || total === 0) {
      return;
    }
    const next = Math.min(total, Math.max(1, parsed)) - 1;
    if (next !== cursor) onSeek(next);
  };
  return (
    <div
      data-testid="yolo-playback-toolbar"
      className="grid min-h-9 shrink-0 grid-cols-[1fr_auto_1fr] items-center gap-2 border-t border-line bg-panel px-2 @max-[860px]:grid-cols-1 @max-[860px]:gap-y-1"
    >
      {/* 宽了才留左侧空列把中间控件居中；画面栏一窄就收掉，让控件和动作各占一行 */}
      <div aria-hidden className="@max-[860px]:hidden" />
      <div className="flex items-center justify-center gap-0.5">
        <IconButton
          testId="yolo-frame-first"
          label="跳到最早帧"
          title="跳到录制里最早的一帧"
          disabled={total < 2}
          onClick={() => onSeek(0)}
        >
          <SkipBack className="size-3.5" strokeWidth={1.75} />
        </IconButton>
        <IconButton
          testId="yolo-frame-prev"
          label="上一帧"
          disabled={total < 2}
          onClick={() => onSeek(cursor - 1)}
        >
          <ChevronLeft className="size-3.5" strokeWidth={1.75} />
        </IconButton>
        <IconButton
          testId="yolo-frame-play"
          label={playing ? '暂停录制回放' : '播放录制'}
          title={playing ? '暂停当前录制' : '从当前帧播放录制'}
          pressed={playing}
          // 实时检测时也要能播/换帧：只有录制中才锁住回放。
          disabled={total < 2 || recording}
          onClick={onPlayTake}
        >
          {playing ? (
            <Pause className="size-3.5" strokeWidth={1.75} />
          ) : (
            <Play className="size-3.5" strokeWidth={1.75} />
          )}
        </IconButton>
        <IconButton
          testId="yolo-frame-next"
          label="下一帧"
          disabled={total < 2}
          onClick={() => onSeek(cursor + 1)}
        >
          <ChevronRight className="size-3.5" strokeWidth={1.75} />
        </IconButton>
        <IconButton
          testId="yolo-frame-last"
          label="跳到最新帧"
          title="跳到录制里最新的一帧"
          disabled={total < 2}
          onClick={() => onSeek(total - 1)}
        >
          <SkipForward className="size-3.5" strokeWidth={1.75} />
        </IconButton>
      </div>
      {/* 右侧动作组：栏窄时换行而不是被裁掉。以前整条 overflow-x-auto + 右组不换行，
          训练页画面栏一窄，最后几个按钮（复制/刷新/实时）就被右边缘切掉一半。 */}
      <div
        data-testid="yolo-playback-actions"
        className="flex min-w-0 flex-wrap items-center justify-end gap-x-2 gap-y-1"
      >
        <label className="flex shrink-0 items-center gap-1 text-badge text-faint">
          回放
          <select
            data-testid="yolo-playback-fps"
            aria-label="回放帧率"
            value={playbackFps}
            onChange={(event) => onPlaybackFpsChange(Number(event.target.value))}
            className="h-6 rounded-sm border border-line bg-canvas px-1 text-badge text-dim focus:border-brand focus:outline-none"
          >
            {PLAYBACK_FPS_OPTIONS.map((value) => (
              <option key={value} value={value}>
                {value} fps
              </option>
            ))}
          </select>
        </label>
        <span className="flex min-w-0 shrink-0 items-center gap-0.5 text-badge tabular-nums text-dim">
          <input
            data-testid="yolo-frame-input"
            aria-label="跳到指定帧"
            type="number"
            min={1}
            max={Math.max(1, total)}
            value={frameText}
            disabled={total === 0}
            onChange={(event) => setFrameDraft(event.target.value)}
            onBlur={jumpToFrame}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                jumpToFrame();
              }
            }}
            className="h-6 w-14 rounded-sm border border-line bg-canvas px-1 text-center text-badge tabular-nums text-fg focus:border-brand focus:outline-none disabled:opacity-40"
          />
          <span className="tabular-nums text-dim">/ {total > 0 ? total : 0}</span>
          <span data-testid="yolo-frame-counter" className="sr-only">
            {total > 0 ? `${cursor + 1} / ${total}` : '未录制'}
          </span>
        </span>
        <div className="flex shrink-0 items-center gap-0.5">
          <IconButton
            testId="yolo-copy-marks-next"
            label="复制标注到下一帧"
            title="把当前帧的标注框原样复制到下一帧，再微调位置"
            disabled={running || total < 2}
            onClick={() => onCopyMarksToNext?.()}
          >
            <Copy aria-hidden="true" className="size-3.5" strokeWidth={1.75} />
          </IconButton>
          <IconButton
            testId="yolo-refresh-frame"
            label="刷新参考帧"
            text="刷新"
            title={
              isEditMode
                ? '重新取当前画面当背景（在它上面可以继续框新示例）'
                : '重新取最近帧（标注时画面是冻结的）'
            }
            disabled={running}
            onClick={onRefresh}
          >
            <RefreshCw aria-hidden="true" className="size-3.5" strokeWidth={1.75} />
          </IconButton>
          <IconButton
            testId="yolo-frame-live"
            label={following ? '暂停实时画面' : '查看实时画面'}
            text="实时"
            title={following ? '暂停实时画面（冻结当前帧）' : '查看设备最新画面'}
            pressed={following}
            disabled={running}
            onClick={onFollow}
          >
            <Radio aria-hidden="true" className="size-3.5" strokeWidth={1.75} />
          </IconButton>
        </div>
      </div>
    </div>
  );
}

export function YoloRecordingPanel({
  recording,
  recordSeconds,
  sampleEvery = 5,
  onSampleEveryChange,
  takes,
  activeTakeId,
  currentTake,
  liveTake,
  cursor,
  deviceId,
  playbackFps,
  media,
  annotationMarks = [],
  onSelectAnnotation,
  onDeleteFrames,
  onPlayFrames,
  onAnnotateFrames,
  selectionBusy = false,
  deduplicateBusy = false,
  onDeduplicate,
  onRecord,
  recordDisabled = false,
  onSelectTake,
  onRemoveTake,
  onSeek,
  playing = false,
  onTogglePlay,
}: {
  recording: boolean;
  recordSeconds: number;
  sampleEvery?: number;
  onSampleEveryChange?: (value: number) => void;
  takes: readonly RecordingTake[];
  activeTakeId: string | null;
  currentTake: RecordingTake | null;
  /** 录制中的活 take：时间轴边录边长 */
  liveTake: RecordingTake | null;
  cursor: number;
  /** 设备 id：时间轴头部自己订阅实时帧率（叶子组件），面板不订阅。 */
  deviceId: string;
  playbackFps: number;
  /** 帧/缩略图缓存：面板与时间轴直接从这里取小图，不经过编辑器顶层 state。 */
  media: FrameMediaStore;
  /** 当前录像的全部标注（enable 状态在面板内筛）：时间轴徽标与跳转都基于它。 */
  annotationMarks?: readonly ExampleMark[];
  onSelectAnnotation?: (id: string) => void;
  onDeleteFrames?: (frames: readonly number[]) => void;
  onPlayFrames?: (frames: readonly number[]) => void;
  onAnnotateFrames?: (frames: readonly number[]) => void;
  selectionBusy?: boolean;
  deduplicateBusy?: boolean;
  onDeduplicate?: (threshold: number) => void;
  onRecord: () => void;
  recordDisabled?: boolean;
  onSelectTake: (id: string) => void;
  onRemoveTake: (id: string) => void;
  onSeek: (position: number) => void;
  playing?: boolean;
  onTogglePlay?: () => void;
}): ReactNode {
  const [highlightAnnotated, setHighlightAnnotated] = useState(true);
  const [picked, setPicked] = useState<{ recordingId?: string; positions: readonly number[] }>({
    positions: [],
  });
  // 只有录制中才用活 take；停止后的收尾阶段不要拿它冒充当前时间轴（否则和播放条对不上）
  const timelineTake = recording ? liveTake : currentTake;
  const indices = useMemo(() => timelineTake?.indices ?? [], [timelineTake?.indices]);
  const selection = picked.recordingId === timelineTake?.recordingId ? picked.positions : [];
  const setSelection = (positions: readonly number[]): void =>
    setPicked({ recordingId: timelineTake?.recordingId, positions });
  const duration = takeDurationText(indices, timelineTake?.fps);
  // 缩略图到达时只让本面板（和时间轴）重渲染；标注徽标沿用同一份缓存做老数据回退。
  useFrameMediaVersion(media);
  const annotations = useMemo(
    () => annotationsOf(annotationMarks, timelineTake?.recordingId, indices, media),
    [annotationMarks, timelineTake?.recordingId, indices, media],
  );
  const selectedFrames = selection
    .map((position) => indices[position])
    .filter((frame): frame is number => frame !== undefined);
  // 没有选区时删除的是当前帧（黄框）：单帧不用先拖出选区。
  const currentFrame = indices[Math.min(Math.max(0, cursor), Math.max(0, indices.length - 1))];
  const deleteSelection = (): void => {
    const frames = selectedFrames.length > 0 ? selectedFrames : currentFrame === undefined ? [] : [currentFrame];
    if (recording || selectionBusy || frames.length === 0) return;
    onDeleteFrames?.(frames);
    setSelection([]);
  };
  return (
    <div
      data-testid="yolo-timeline-panel"
      className="flex h-[180px] min-w-0 shrink-0 flex-col overflow-hidden border-t border-line bg-raised"
    >
      <div
        data-testid="yolo-recording-header"
        className="flex h-7 shrink-0 items-center gap-1.5 overflow-x-auto border-b border-line bg-panel px-2"
      >
        <div className="flex min-w-0 items-center gap-1">
          <IconButton
            testId="yolo-record"
            compact
            label={recording ? '停止录制' : '开始录制'}
            title={recording ? '停止录制并保存这一条' : '开始录制（可录多次）'}
            pressed={recording}
            tone="danger"
            disabled={!recording && recordDisabled}
            onClick={onRecord}
          >
            {recording ? (
              <Square aria-hidden="true" className="size-2.5 fill-current" strokeWidth={1.5} />
            ) : (
              <Circle aria-hidden="true" className="size-2.5 fill-current" strokeWidth={1.5} />
            )}
          </IconButton>
          <label
            title="每隔几帧采 1 张"
            className="flex h-5 shrink-0 items-center gap-1 whitespace-nowrap text-badge text-faint"
          >
            每
            <input
              aria-label="录制抽帧间隔"
              data-testid="yolo-record-sample-every"
              type="number"
              min={1}
              max={300}
              step={1}
              value={sampleEvery}
              disabled={recording}
              onChange={(event) => onSampleEveryChange?.(event.target.valueAsNumber)}
              className="h-5 w-9 rounded-sm border border-line bg-canvas px-1 text-center tabular-nums text-fg focus:border-brand focus:outline-none disabled:opacity-40"
            />
            帧采1张
          </label>
          {recording ? (
            <span className="min-w-8 px-1 text-badge tabular-nums text-failed">{recordSeconds}s</span>
          ) : null}
        </div>
        {selectedFrames.length > 0 ? (
          <div className="ml-2 flex shrink-0 items-center gap-1.5 text-badge">
            <span className="tabular-nums text-dim">选中 {selectedFrames.length} 帧</span>
            <button
              type="button"
              data-testid="yolo-play-selected-frames"
              disabled={recording || selectionBusy}
              onClick={() => onPlayFrames?.(selectedFrames)}
              title="从选区第一帧播放，到选区末帧停止"
              className="h-5 rounded-sm border border-line bg-canvas px-1.5 text-badge text-dim hover:border-brand/50 hover:bg-raised hover:text-fg disabled:opacity-35"
            >
              播放选区
            </button>
            <button
              type="button"
              data-testid="yolo-annotate-selected-frames"
              disabled={recording || selectionBusy}
              onClick={() => onAnnotateFrames?.(selectedFrames)}
              title="只智能标注选区内尚未处理的帧；需先框选参考目标"
              className="h-5 rounded-sm border border-line bg-canvas px-1.5 text-badge text-dim hover:border-brand/50 hover:bg-raised hover:text-fg disabled:opacity-35"
            >
              标注选区
            </button>
            <button
              type="button"
              data-testid="yolo-drop-selected-frames"
              disabled={recording || selectionBusy}
              title={recording ? '录制中不能删帧' : '删除选中的这段帧（标注框会一起清掉）'}
              onClick={deleteSelection}
              className="h-5 rounded-sm border border-failed/50 bg-canvas px-1.5 text-badge text-failed hover:bg-failed/10 disabled:opacity-35"
            >
              删除这段
            </button>
            <button
              type="button"
              onClick={() => setSelection([])}
              className="h-6 rounded-sm px-1.5 text-badge text-faint hover:text-fg"
            >
              取消
            </button>
          </div>
        ) : currentFrame !== undefined && !recording && onDeleteFrames ? (
          <button
            type="button"
            data-testid="yolo-drop-current-frame"
            disabled={selectionBusy}
            title="删除当前帧（黄框）和它的标注框"
            onClick={deleteSelection}
            className="ml-2 h-5 shrink-0 rounded-sm border border-failed/50 bg-canvas px-1.5 text-badge text-failed hover:bg-failed/10 disabled:opacity-35"
          >
            删除当前帧
          </button>
        ) : null}
        {onDeduplicate ? (
          <RecordingDeduplicateControl
            disabled={recording || selectionBusy || indices.length < 2}
            busy={deduplicateBusy}
            onRun={onDeduplicate}
          />
        ) : null}
        <label
          className={`${onDeduplicate ? '' : 'ml-auto '}flex shrink-0 items-center gap-1.5 text-badge text-dim`}
        >
          <input
            type="checkbox"
            checked={highlightAnnotated}
            onChange={(event) => setHighlightAnnotated(event.target.checked)}
            className="size-3 accent-[var(--brand)]"
          />
          突出已标注帧
        </label>
      </div>
      <div
        data-testid="yolo-timeline-dock"
        className="grid min-h-0 flex-1 grid-cols-[minmax(140px,200px)_minmax(0,1fr)] overflow-hidden"
      >
        <section
          aria-label="录制列表"
          className="flex min-h-0 min-w-0 flex-col overflow-x-hidden overflow-y-auto border-r border-line bg-canvas p-px gap-px"
        >
          {recording && liveTake ? (
            <div
              data-testid="yolo-live-take"
              className="flex h-[26px] shrink-0 items-center gap-1.5 rounded-sm bg-failed/10 px-2 text-badge text-fg"
            >
              <span className="size-1.5 shrink-0 animate-pulse rounded-full bg-failed" />
              <span className="min-w-0 flex-1 truncate">{liveTake.label}</span>
              <span className="shrink-0 text-[10px] tabular-nums text-faint">
                {liveTake.indices.length} 帧
              </span>
            </div>
          ) : null}
          {takes.map((take) => (
            <div
              key={take.id}
              className={cn(
                'group flex h-[26px] shrink-0 items-center gap-1.5 rounded-sm pl-2 pr-1 text-badge',
                activeTakeId === take.id ? 'bg-active text-fg' : 'text-dim hover:bg-raised hover:text-fg',
              )}
            >
              <span
                aria-hidden
                className={cn(
                  'size-1.5 shrink-0 rounded-full',
                  activeTakeId === take.id ? 'bg-brand' : 'bg-faint/60',
                )}
              />
              <button
                type="button"
                data-testid={`yolo-take-${take.id}`}
                disabled={recording}
                onClick={() => onSelectTake(take.id)}
                className="flex h-full min-w-0 flex-1 items-center gap-1.5 text-left disabled:cursor-not-allowed disabled:opacity-50"
                title={recording ? '先停止当前录制再切换' : `${take.label} · ${take.indices.length} 帧`}
              >
                <span className="min-w-0 flex-1 truncate">{take.label}</span>
                <span className="shrink-0 tabular-nums text-faint">{take.indices.length} 帧</span>
              </button>
              <button
                type="button"
                aria-label={`删除 ${take.label}`}
                disabled={recording}
                onClick={() => onRemoveTake(take.id)}
                className="flex size-5 shrink-0 items-center justify-center rounded-sm text-faint opacity-0 hover:text-failed group-hover:opacity-100 focus-visible:opacity-100 disabled:cursor-not-allowed disabled:group-hover:opacity-40"
                title={recording ? '先停止当前录制再删除' : '删除这条录制'}
              >
                <Trash2 className="size-3" strokeWidth={1.75} />
              </button>
            </div>
          ))}
        </section>
        <section
          aria-label="时间轴"
          className="flex min-h-0 min-w-0 flex-col gap-1.5 overflow-hidden px-3 py-2"
        >
          <div className="flex min-h-4 items-center justify-between gap-2 text-badge text-dim">
            <span className="flex min-w-0 items-center gap-1.5">
              {recording ? (
                <span className="flex shrink-0 items-center gap-1 text-failed">
                  <span className="size-1.5 animate-pulse rounded-full bg-failed" />
                  正在录制 {indices.length} 帧
                </span>
              ) : null}
            </span>
            <span data-testid="yolo-timeline-fps" className="truncate tabular-nums text-faint">
              画面 <FrameFpsReadout deviceId={deviceId} /> fps · 回放 {playbackFps.toFixed(1)} fps
              {duration ? ` · ${duration}` : ''}
            </span>
          </div>
          <FrameTimeline
            annotations={annotations}
            showAnnotationTrack={highlightAnnotated}
            onSelectAnnotation={onSelectAnnotation}
            selection={selection}
            onSelectionChange={setSelection}
            onDeleteSelection={deleteSelection}
            indices={indices}
            cursor={cursor}
            recording={recording}
            fps={timelineTake?.fps}
            disabled={indices.length < 2}
            media={media}
            recordingId={timelineTake?.recordingId}
            onSeek={onSeek}
            playing={playing}
            playbackFps={playbackFps}
            onTogglePlay={onTogglePlay}
          />
        </section>
      </div>
    </div>
  );
}
