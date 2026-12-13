/** 「样本」页签底栏：持续框选样本、检测画面来源、开始/停止检测、保存。 */
import { Play, Square } from 'lucide-react';
import type { ReactNode } from 'react';

import { SampleCaptureToggle } from '@/features/device/record/SampleCaptureToggle';
import type { YoloSettingsPanelProps } from '@/features/device/yolo/YoloSettingsPanel';
import { cn } from '@/lib/utils';

export function YoloDetectFooter({
  props,
  hasReferences,
  workspaceAction,
  showSampleCapture = false,
}: {
  readonly props: YoloSettingsPanelProps;
  readonly hasReferences: boolean;
  readonly workspaceAction?: ReactNode;
  /** 只有「样本」页签才有持续框选；标注数据集页签不显示。 */
  readonly showSampleCapture?: boolean;
}): ReactNode {
  const {
    annotationMode = false,
    detectionSource = 'live',
    running,
    assistBusy = false,
    onDetectionSourceChange,
    toggleDetection,
    ready,
    videoDetectionAvailable = false,
    modelType,
    modelRegistered,
    detectionClasses,
    assistModel = '',
    saveActions,
    sampleCapture = false,
    onToggleSampleCapture,
  } = props;
  const detectMode = modelType === 'fixed';
  const promptMode = modelType === 'prompt';
  // 未登记：禁止开始检测，并给出明确状态而不是假装成 prompt/fixed。
  const modelUnregistered = modelType === '' && !modelRegistered;
  return (
    <div className="shrink-0 border-t border-line p-2">
      {/* 最上面一行：左边「框选样本」，右边「工作台」 */}
      {workspaceAction || (showSampleCapture && onToggleSampleCapture) ? (
        <div className="mb-2 flex h-6 items-center gap-2">
          {showSampleCapture && onToggleSampleCapture ? (
            <SampleCaptureToggle
              active={sampleCapture}
              disabled={running || assistBusy}
              onToggle={onToggleSampleCapture}
            />
          ) : null}
          <span className="min-w-0 flex-1" />
          {workspaceAction ? (
            <div className="flex min-w-0 items-center gap-1 text-badge">{workspaceAction}</div>
          ) : null}
        </div>
      ) : null}

      <div
        className="flex h-7 rounded-sm border border-line bg-canvas p-0.5"
        role="group"
        aria-label="检测画面来源"
      >
        {(['live', 'video'] as const).map((source) => (
          <button
            key={source}
            type="button"
            aria-pressed={detectionSource === source}
            disabled={running || assistBusy || (source === 'video' && !videoDetectionAvailable)}
            onClick={() => onDetectionSourceChange?.(source)}
            className={cn(
              'h-full flex-1 rounded-[2px] text-badge disabled:opacity-40',
              detectionSource === source ? 'bg-raised text-fg' : 'text-dim hover:text-fg',
            )}
          >
            {source === 'live' ? '实时画面' : '单帧检测'}
          </button>
        ))}
      </div>
      <button
        type="button"
        data-testid="yolo-detect-toggle"
        disabled={
          assistBusy ||
          (!running &&
            (!ready ||
              modelUnregistered ||
              (detectionSource === 'video' && !videoDetectionAvailable) ||
              (detectMode && detectionClasses?.length === 0) ||
              ((annotationMode || promptMode || modelType === '') && !hasReferences) ||
              (annotationMode && !assistModel)))
        }
        onClick={toggleDetection}
        title={
          !ready
            ? '先安装 AI 组件'
            : modelUnregistered
              ? '模型未登记'
              : detectionSource === 'video'
                ? videoDetectionAvailable
                  ? '仅检测当前画面一次'
                  : '当前没有可检测的画面'
                : annotationMode
                  ? !assistModel
                    ? '先导入 YOLOE 模型以按样本检测'
                    : '只按启用样本的类别检测实时画面，不使用训练模型的其他类别'
                  : detectMode
                    ? '用训练模型的固定类别连续检测，结果画在画面上'
                    : '用当前参数连续检测，结果画在画面上'
        }
        className={cn(
          'mt-2 flex h-7 w-full items-center justify-center gap-1.5 rounded-sm border bg-canvas text-badge',
          running
            ? 'border-failed/60 text-failed enabled:hover:bg-failed/10'
            : 'border-brand/50 text-brand enabled:hover:bg-brand/15',
          (assistBusy ||
            (!running &&
              (!ready ||
                modelUnregistered ||
                (detectionSource === 'video' && !videoDetectionAvailable) ||
                (detectMode && detectionClasses?.length === 0) ||
                ((annotationMode || promptMode || modelType === '') && !hasReferences) ||
                (annotationMode && !assistModel)))) &&
            'cursor-not-allowed opacity-40',
        )}
      >
        {running ? (
          <Square className="size-3.5" strokeWidth={1.75} />
        ) : (
          <Play className="size-3.5" strokeWidth={1.75} />
        )}
        {running ? '停止检测' : detectionSource === 'video' ? '检测当前帧' : '开始检测'}
      </button>
      {saveActions}
    </div>
  );
}
