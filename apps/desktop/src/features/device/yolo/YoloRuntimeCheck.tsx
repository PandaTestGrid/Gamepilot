/**
 * AI 识别编辑器里的「运行时判定」：主界面投屏识别此刻的状态/原因，以及按保存参数试跑一次。
 *
 * 纯展示，不发 RPC：`live` / `probeResult` 由 `use-yolo-runtime` 负责，按钮是否可用由调用方决定。
 */
import type { ReactNode } from 'react';

import { Section } from '@/features/device/yolo/YoloDetectConfig';
import { cn } from '@/lib/utils';
import type { YoloRuntimeLive, YoloRuntimeProbe, YoloRuntimeReason, YoloRuntimeState } from '@/lib/rpc';

const STATE_TEXT: Record<YoloRuntimeState, string> = {
  confirmed: '稳定',
  pending: '待确认',
  idle: '未命中',
};

const STATE_TONE: Record<YoloRuntimeState, string> = {
  confirmed: 'text-confirmed',
  pending: 'text-pending',
  idle: 'text-dim',
};

const REASON_TEXT: Record<YoloRuntimeReason, string> = {
  hit: '命中',
  no_hit: '未命中',
  stale: '结果过期',
  preview_hold: '预览让路',
  unavailable: '组件未就绪',
  no_image: '没有画面',
  disabled: '已关闭',
  not_loaded: '未加载',
  skip: '等待生效',
  idle: '等待画面',
};

const PROBE_TITLE = '用已保存参数在当前帧检测一次；运行时识别会暂停约 3 秒';

/** 第二行：已保存的运行参数摘要（阈值/尺寸/分块/ROI/类别数）。 */
function savedSpecText(spec: NonNullable<YoloRuntimeLive['spec']>): string {
  return [
    `已存 ${spec.threshold.toFixed(2)}`,
    String(spec.imgsz),
    `分块${spec.tile ? ` ${spec.tileSize}` : '关'}`,
    spec.roi ? 'ROI 有' : 'ROI 无',
    `类别 ${spec.classes.length}`,
  ].join(' · ');
}

function probeText(result: YoloRuntimeProbe): string {
  return `${result.dets.length} 个目标 · ${Math.round(result.ms)}ms · 帧龄 ${Math.round(result.frameAgeMs)}ms`;
}

export function YoloRuntimeCheck({
  label,
  live,
  liveError,
  probing,
  probeResult,
  probeError,
  canProbe,
  onProbe,
}: {
  readonly label: string | null;
  readonly live: YoloRuntimeLive | null;
  readonly liveError: string | null;
  readonly probing: boolean;
  readonly probeResult: YoloRuntimeProbe | null;
  readonly probeError: string | null;
  readonly canProbe: boolean;
  readonly onProbe: () => void;
}): ReactNode {
  if (!label) {
    return (
      <Section title="运行时判定">
        <p data-testid="yolo-runtime-unsaved" className="text-badge text-faint">
          保存识别器后可看运行时判定
        </p>
      </Section>
    );
  }
  return (
    <Section title="运行时判定">
      {live ? (
        <p data-testid="yolo-runtime-state" className={cn('text-badge', STATE_TONE[live.state])}>
          {`${STATE_TEXT[live.state]} · ${live.score.toFixed(2)}${
            live.reason === 'hit' ? '' : `（${REASON_TEXT[live.reason]}）`
          }`}
        </p>
      ) : null}
      {!live && liveError ? (
        <p data-testid="yolo-runtime-live-error" className="text-badge text-failed">
          {liveError}
        </p>
      ) : null}
      {live?.spec ? (
        <p data-testid="yolo-runtime-spec" className="text-badge text-faint">
          {savedSpecText(live.spec)}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          data-testid="yolo-runtime-probe"
          disabled={!canProbe || probing}
          title={PROBE_TITLE}
          onClick={onProbe}
          className="h-6 shrink-0 rounded-sm border border-line bg-canvas px-2 text-badge text-dim hover:border-brand/50 hover:bg-raised hover:text-fg disabled:opacity-40"
        >
          按保存参数试跑
        </button>
        {probeError ? (
          <span data-testid="yolo-runtime-probe-error" className="min-w-0 text-badge text-failed">
            {probeError}
          </span>
        ) : probeResult ? (
          <span data-testid="yolo-runtime-probe-result" className="min-w-0 text-badge text-dim">
            {probeText(probeResult)}
          </span>
        ) : null}
      </div>
    </Section>
  );
}
