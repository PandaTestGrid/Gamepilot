/**
 * 本地 YOLOE tab 的内容：先框几个模板样本（按类别），再让 YOLOE 批量标注。
 * 类别树/检测参数/采纳按钮都复用现成组件，这里只做编排。
 */
import type { ReactNode } from 'react';

import { SampleCaptureToggle } from '@/features/device/record/SampleCaptureToggle';
import { SampleCategoryTree } from '@/features/device/annotate/SampleCategoryTree';
import type { YoloSettingsPanelProps } from '@/features/device/yolo/YoloSettingsPanel';
import { YoloeParamsPanel } from '@/features/device/yolo/dialog/YoloeParamsPanel';
import { isSampleMark } from '@/features/device/yolo/dialog/types';

export function YoloeAssistPane({
  props,
}: {
  readonly props: YoloSettingsPanelProps;
}): ReactNode {
  const {
    marks,
    sampleCapture = false,
    onToggleSampleCapture,
    running,
    assistBusy = false,
    assistAutoNext = false,
    onAssistAutoNextChange,
    onAdoptAssist,
    onAdoptAllAssist,
    currentAssistCount = 0,
    assistCount = 0,
    preview = null,
    assistWarming = false,
    assistWarmError = null,
  } = props;
  const sampleCount = marks.filter(isSampleMark).length;

  return (
    <div data-testid="vision-yoloe-pane" className="flex min-w-0 flex-col gap-3">
      {assistWarming || assistWarmError ? (
        <div
          role={assistWarmError ? 'alert' : 'status'}
          data-testid="vision-yoloe-warm"
          className={`flex min-w-0 items-center gap-2 text-badge ${assistWarmError ? 'text-failed' : 'text-dim'}`}
        >
          {assistWarmError ? (
            <span className="min-w-0 flex-1 truncate" title={assistWarmError}>
              模型加载失败：{assistWarmError}
            </span>
          ) : (
            <span>正在加载 YOLOE 模型…</span>
          )}
        </div>
      ) : null}
      <div className="flex min-w-0 items-center gap-2">
        <SampleCaptureToggle
          active={sampleCapture}
          disabled={running || assistBusy}
          onToggle={onToggleSampleCapture}
          testId="vision-yoloe-sample-capture"
        />
        <span className="min-w-0 flex-1 truncate text-badge text-faint">
          {sampleCapture ? '在画面上连续框选模板样本' : `${sampleCount} 个模板样本`}
        </span>
        <label
          className="flex shrink-0 cursor-pointer items-center gap-1.5 text-badge text-dim"
          title="勾选后从当前帧一直标注到末帧；不勾选只标注当前帧"
        >
          <input
            type="checkbox"
            aria-label="自动下一个"
            checked={assistAutoNext}
            disabled={running || assistBusy}
            onChange={(event) => onAssistAutoNextChange?.(event.target.checked)}
            className="size-3 accent-[var(--brand)]"
          />
          自动下一个
        </label>
      </div>

      {preview || running ? (
        <div className="flex flex-wrap items-center gap-2 text-badge text-faint">
          <span role="status">
            {running && !preview ? '检测中…' : preview ? `${preview.dets.length} 个目标 · ${Math.round(preview.ms)}ms` : null}
          </span>
        </div>
      ) : null}

      {currentAssistCount > 0 || assistCount > 0 ? (
        <div className="flex flex-wrap items-center gap-2">
          {currentAssistCount > 0 ? (
            <button
              type="button"
              disabled={assistBusy}
              onClick={onAdoptAssist}
              className="h-6 rounded-sm border border-line bg-canvas px-2 text-badge text-dim hover:border-brand/50 hover:bg-raised hover:text-fg disabled:opacity-35"
            >
              采纳当前帧 {currentAssistCount} 个
            </button>
          ) : null}
          {assistCount > 0 ? (
            <button
              type="button"
              disabled={assistBusy}
              onClick={onAdoptAllAssist}
              title="跳过逐帧确认，采纳所有待审核候选框"
              className="h-6 text-badge text-dim underline underline-offset-2 disabled:opacity-40"
            >
              采纳全部 {assistCount} 个（跳过审核）
            </button>
          ) : null}
        </div>
      ) : null}

      <SampleCategoryTree props={props} listLabel="模板类别" />

      <div className="border-t border-line pt-3">
        <YoloeParamsPanel props={props} />
      </div>
    </div>
  );
}
